// Native macOS OpenGL surface for embedded libmpv rendering behind WKWebView.
//
// Performance architecture:
// - Inserts a Retina-aware NSOpenGLView (`KinoGLView`) into the main Tauri
//   NSWindow's contentView strictly below the WKWebView.
// - All `mpv_render_context_update`, `mpv_render_context_render`, and
//   `CGLFlushDrawable` calls execute on a dedicated high-priority serial
//   dispatch queue (`dev.freebuff.kino.mpv-render`) so vsync waits and 4K
//   frame rendering NEVER block the Cocoa/WKWebView main thread.
// - Only renders when `mpv_render_context_update` reports
//   `MPV_RENDER_UPDATE_FRAME` (or when forced by a resize/redraw).
// - Sets WKWebView's `drawsBackground = NO` so the inline Svelte HUD renders
//   transparently on top of zero-copy VideoToolbox hardware-decoded video.

#import <AppKit/AppKit.h>
#import <CoreFoundation/CoreFoundation.h>
#import <OpenGL/OpenGL.h>
#import <OpenGL/gl3.h>
#import <WebKit/WebKit.h>

#include <stdatomic.h>
#include <stdbool.h>
#include <stdint.h>

static const int KINO_MPV_RENDER_PARAM_INVALID = 0;
static const int KINO_MPV_RENDER_PARAM_API_TYPE = 1;
static const int KINO_MPV_RENDER_PARAM_OPENGL_INIT_PARAMS = 2;
static const int KINO_MPV_RENDER_PARAM_OPENGL_FBO = 3;
static const int KINO_MPV_RENDER_PARAM_FLIP_Y = 4;
static const int KINO_MPV_RENDER_PARAM_BLOCK_FOR_TARGET_TIME = 12;

static const uint64_t KINO_MPV_RENDER_UPDATE_FRAME = 1ULL << 0;

typedef struct {
    int type;
    void *data;
} kino_mpv_render_param;

typedef struct {
    void *(*get_proc_address)(void *ctx, const char *name);
    void *get_proc_address_ctx;
    const char *extra_exts;
} kino_mpv_opengl_init_params;

typedef struct {
    int fbo;
    int w;
    int h;
    int internal_format;
} kino_mpv_opengl_fbo;

typedef int (*kino_mpv_render_create_fn)(void **res, void *mpv, kino_mpv_render_param *params);
typedef void (*kino_mpv_render_set_update_cb_fn)(void *ctx, void (*cb)(void *), void *cb_ctx);
typedef uint64_t (*kino_mpv_render_update_fn)(void *ctx);
typedef int (*kino_mpv_render_fn)(void *ctx, kino_mpv_render_param *params);
typedef void (*kino_mpv_render_report_swap_fn)(void *ctx);
typedef void (*kino_mpv_render_free_fn)(void *ctx);

static void *kino_gl_get_proc_address(void *ctx, const char *name) {
    (void)ctx;
    if (!name) {
        return NULL;
    }
    static CFBundleRef gl_bundle = NULL;
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        gl_bundle = CFBundleGetBundleWithIdentifier(CFSTR("com.apple.opengl"));
        if (gl_bundle) {
            CFRetain(gl_bundle);
        }
    });
    if (!gl_bundle) {
        return NULL;
    }
    CFStringRef symbol = CFStringCreateWithCString(
        kCFAllocatorDefault,
        name,
        kCFStringEncodingASCII
    );
    if (!symbol) {
        return NULL;
    }
    void *addr = CFBundleGetFunctionPointerForName(gl_bundle, symbol);
    CFRelease(symbol);
    return addr;
}

@interface KinoGLView : NSOpenGLView {
@public
    void *_renderCtx;
    kino_mpv_render_set_update_cb_fn _setUpdateCb;
    kino_mpv_render_update_fn _updateFn;
    kino_mpv_render_fn _renderFn;
    kino_mpv_render_report_swap_fn _reportSwapFn;
    kino_mpv_render_free_fn _freeFn;
    dispatch_queue_t _renderQueue;
    CGLContextObj _cglCtx;
    atomic_bool _alive;
    atomic_bool _renderQueued;
    atomic_int _backingWidth;
    atomic_int _backingHeight;
}
- (void)updateBackingSize;
- (void)enqueueRenderForce:(BOOL)force;
- (void)renderOnQueueForce:(BOOL)force;
- (void)teardownContext;
@end

static KinoGLView *g_glView = nil;
static __weak WKWebView *g_wkWebView = nil;
static bool g_cursorHidden = false;

static void kino_mpv_update_cb(void *cb_ctx) {
    KinoGLView *view = (__bridge KinoGLView *)cb_ctx;
    if (!view || !atomic_load(&view->_alive)) {
        return;
    }
    [view enqueueRenderForce:NO];
}

@implementation KinoGLView

- (BOOL)isOpaque {
    return YES;
}

- (void)prepareOpenGL {
    [super prepareOpenGL];
    NSOpenGLContext *ctx = [self openGLContext];
    GLint swapInterval = 1;
    [ctx setValues:&swapInterval forParameter:NSOpenGLContextParameterSwapInterval];
    _cglCtx = [ctx CGLContextObj];
    [self updateBackingSize];
}

- (void)updateBackingSize {
    NSRect backing = [self convertRectToBacking:self.bounds];
    int w = (int)backing.size.width;
    int h = (int)backing.size.height;
    atomic_store(&_backingWidth, w);
    atomic_store(&_backingHeight, h);
}

- (void)reshape {
    [super reshape];
    [self updateBackingSize];
    NSOpenGLContext *ctx = [self openGLContext];
    CGLContextObj cgl = ctx ? [ctx CGLContextObj] : NULL;
    if (cgl) {
        CGLLockContext(cgl);
        [ctx update];
        CGLUnlockContext(cgl);
    }
    [self enqueueRenderForce:YES];
}

- (void)viewDidChangeBackingProperties {
    [super viewDidChangeBackingProperties];
    [self updateBackingSize];
    [self enqueueRenderForce:YES];
}

- (void)drawRect:(NSRect)dirtyRect {
    (void)dirtyRect;
    [self updateBackingSize];
    [self enqueueRenderForce:YES];
}

- (void)enqueueRenderForce:(BOOL)force {
    if (!atomic_load(&_alive) || !_renderQueue) {
        return;
    }
    if (!force) {
        bool expected = false;
        if (!atomic_compare_exchange_strong(&_renderQueued, &expected, true)) {
            return;
        }
    }
    __weak KinoGLView *weakSelf = self;
    dispatch_async(_renderQueue, ^{
        KinoGLView *strongSelf = weakSelf;
        if (!strongSelf) {
            return;
        }
        if (!force) {
            atomic_store(&strongSelf->_renderQueued, false);
        }
        [strongSelf renderOnQueueForce:force];
    });
}

- (void)renderOnQueueForce:(BOOL)force {
    if (!atomic_load(&_alive) || !_renderCtx || !_renderFn) {
        return;
    }
    CGLContextObj cgl = _cglCtx;
    if (!cgl) {
        return;
    }

    bool shouldRender = force;
    if (_updateFn) {
        uint64_t flags = _updateFn(_renderCtx);
        if ((flags & KINO_MPV_RENDER_UPDATE_FRAME) != 0) {
            shouldRender = true;
        }
    }
    if (!shouldRender) {
        return;
    }

    int width = atomic_load(&_backingWidth);
    int height = atomic_load(&_backingHeight);
    if (width <= 0 || height <= 0) {
        return;
    }

    CGLLockContext(cgl);
    CGLSetCurrentContext(cgl);

    GLint fbo = 0;
    glGetIntegerv(GL_FRAMEBUFFER_BINDING, &fbo);

    kino_mpv_opengl_fbo mpv_fbo = {
        .fbo = (int)fbo,
        .w = width,
        .h = height,
        .internal_format = 0,
    };
    int flip_y = 1;
    // On the dedicated off-main-thread render queue, let libmpv pace each
    // frame to its exact target presentation timestamp (non-blocking only on
    // forced resize/redraw passes).
    int block = force ? 0 : 1;
    kino_mpv_render_param params[] = {
        { KINO_MPV_RENDER_PARAM_OPENGL_FBO, &mpv_fbo },
        { KINO_MPV_RENDER_PARAM_FLIP_Y, &flip_y },
        { KINO_MPV_RENDER_PARAM_BLOCK_FOR_TARGET_TIME, &block },
        { KINO_MPV_RENDER_PARAM_INVALID, NULL },
    };
    _renderFn(_renderCtx, params);
    CGLFlushDrawable(cgl);
    if (_reportSwapFn) {
        _reportSwapFn(_renderCtx);
    }

    CGLUnlockContext(cgl);
}

- (void)teardownContext {
    atomic_store(&_alive, false);
    void *ctx_ptr = _renderCtx;
    if (ctx_ptr && _setUpdateCb) {
        _setUpdateCb(ctx_ptr, NULL, NULL);
    }

    // Drain any in-flight render on the dedicated queue before destroying the mpv render context.
    if (_renderQueue) {
        dispatch_sync(_renderQueue, ^{
            void *ptr = self->_renderCtx;
            self->_renderCtx = NULL;
            if (!ptr) {
                return;
            }
            CGLContextObj cgl = self->_cglCtx;
            if (cgl) {
                CGLLockContext(cgl);
                CGLSetCurrentContext(cgl);
            }
            if (self->_freeFn) {
                self->_freeFn(ptr);
            }
            if (cgl) {
                CGLSetCurrentContext(NULL);
                CGLUnlockContext(cgl);
            }
        });
    } else if (ctx_ptr) {
        _renderCtx = NULL;
        if (_freeFn) {
            _freeFn(ctx_ptr);
        }
    }
}

@end

static NSOpenGLPixelFormat *kino_create_pixel_format(void) {
    NSOpenGLPixelFormatAttribute attrs[] = {
        NSOpenGLPFAOpenGLProfile, NSOpenGLProfileVersion3_2Core,
        NSOpenGLPFADoubleBuffer,
        NSOpenGLPFAColorSize, 24,
        NSOpenGLPFAAlphaSize, 8,
        NSOpenGLPFAAccelerated,
        NSOpenGLPFAAllowOfflineRenderers,
        (NSOpenGLPixelFormatAttribute)kCGLPFASupportsAutomaticGraphicsSwitching,
        0
    };
    NSOpenGLPixelFormat *fmt = [[NSOpenGLPixelFormat alloc] initWithAttributes:attrs];
    if (fmt) {
        return fmt;
    }
    NSOpenGLPixelFormatAttribute fallback[] = {
        NSOpenGLPFAOpenGLProfile, NSOpenGLProfileVersion3_2Core,
        NSOpenGLPFADoubleBuffer,
        0
    };
    return [[NSOpenGLPixelFormat alloc] initWithAttributes:fallback];
}

static void kino_set_cursor_hidden_main(bool hidden) {
    if (hidden == g_cursorHidden) {
        return;
    }
    g_cursorHidden = hidden;
    if (hidden) {
        [NSCursor hide];
    } else {
        [NSCursor unhide];
    }
}

void kino_macgl_teardown_main(void) {
    if (g_glView) {
        [g_glView teardownContext];
        [g_glView removeFromSuperview];
        g_glView = nil;
    }
    WKWebView *wk = g_wkWebView;
    if (wk) {
        @try {
            [wk setValue:@YES forKey:@"drawsBackground"];
        } @catch (NSException *ignored) {
            (void)ignored;
        }
        [wk setHidden:NO];
    }
    g_wkWebView = nil;
    kino_set_cursor_hidden_main(false);
}

int kino_macgl_attach_main(
    void *ns_window_ptr,
    void *wk_webview_ptr,
    void *mpv_handle,
    kino_mpv_render_create_fn create_fn,
    kino_mpv_render_set_update_cb_fn set_update_cb_fn,
    kino_mpv_render_update_fn update_fn,
    kino_mpv_render_fn render_fn,
    kino_mpv_render_report_swap_fn report_swap_fn,
    kino_mpv_render_free_fn free_fn,
    bool svelte_hud
) {
    if (!ns_window_ptr || !wk_webview_ptr || !mpv_handle || !create_fn || !render_fn || !free_fn) {
        return -1;
    }

    kino_macgl_teardown_main();

    NSWindow *window = (__bridge NSWindow *)ns_window_ptr;
    WKWebView *wk = (__bridge WKWebView *)wk_webview_ptr;
    NSView *content = [window contentView];
    if (!content) {
        return -2;
    }

    NSOpenGLPixelFormat *fmt = kino_create_pixel_format();
    if (!fmt) {
        return -3;
    }

    KinoGLView *glView = [[KinoGLView alloc] initWithFrame:content.bounds pixelFormat:fmt];
    if (!glView) {
        return -4;
    }
    glView.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
    glView.wantsBestResolutionOpenGLSurface = YES;
    glView->_setUpdateCb = set_update_cb_fn;
    glView->_updateFn = update_fn;
    glView->_renderFn = render_fn;
    glView->_reportSwapFn = report_swap_fn;
    glView->_freeFn = free_fn;

    dispatch_queue_attr_t qattr = dispatch_queue_attr_make_with_qos_class(
        DISPATCH_QUEUE_SERIAL,
        QOS_CLASS_USER_INTERACTIVE,
        0
    );
    glView->_renderQueue = dispatch_queue_create("dev.freebuff.kino.mpv-render", qattr);
    atomic_init(&glView->_alive, false);
    atomic_init(&glView->_renderQueued, false);
    atomic_init(&glView->_backingWidth, 0);
    atomic_init(&glView->_backingHeight, 0);

    // Place the OpenGL view strictly below the WKWebView inside the window's contentView.
    NSView *wkParent = [wk superview];
    if (wkParent == content) {
        [content addSubview:glView positioned:NSWindowBelow relativeTo:wk];
    } else if (wkParent) {
        glView.frame = wkParent.bounds;
        [wkParent addSubview:glView positioned:NSWindowBelow relativeTo:wk];
    } else {
        [content addSubview:glView positioned:NSWindowBelow relativeTo:nil];
    }

    [window setBackgroundColor:[NSColor blackColor]];
    @try {
        [wk setValue:@NO forKey:@"drawsBackground"];
    } @catch (NSException *ignored) {
        (void)ignored;
    }
    [wk setHidden:!svelte_hud];

    NSOpenGLContext *ctx = [glView openGLContext];
    if (!ctx) {
        [glView removeFromSuperview];
        return -5;
    }
    CGLContextObj cgl = [ctx CGLContextObj];
    glView->_cglCtx = cgl;
    GLint swapInterval = 1;
    [ctx setValues:&swapInterval forParameter:NSOpenGLContextParameterSwapInterval];
    [glView updateBackingSize];

    if (cgl) {
        CGLLockContext(cgl);
        CGLSetCurrentContext(cgl);
    } else {
        [ctx makeCurrentContext];
    }

    kino_mpv_opengl_init_params gl_init = {
        .get_proc_address = kino_gl_get_proc_address,
        .get_proc_address_ctx = NULL,
        .extra_exts = NULL,
    };
    const char *api_type = "opengl";
    kino_mpv_render_param params[] = {
        { KINO_MPV_RENDER_PARAM_API_TYPE, (void *)api_type },
        { KINO_MPV_RENDER_PARAM_OPENGL_INIT_PARAMS, &gl_init },
        { KINO_MPV_RENDER_PARAM_INVALID, NULL },
    };

    void *render_ctx = NULL;
    int rc = create_fn(&render_ctx, mpv_handle, params);
    if (cgl) {
        CGLSetCurrentContext(NULL);
        CGLUnlockContext(cgl);
    }

    if (rc < 0 || !render_ctx) {
        [glView removeFromSuperview];
        @try {
            [wk setValue:@YES forKey:@"drawsBackground"];
        } @catch (NSException *ignored) {
            (void)ignored;
        }
        [wk setHidden:NO];
        return rc < 0 ? rc : -6;
    }

    glView->_renderCtx = render_ctx;
    atomic_store(&glView->_alive, true);
    g_glView = glView;
    g_wkWebView = wk;

    if (set_update_cb_fn) {
        set_update_cb_fn(render_ctx, kino_mpv_update_cb, (__bridge void *)glView);
    }

    [glView enqueueRenderForce:YES];
    return 0;
}

void kino_macgl_queue_render(void) {
    KinoGLView *view = g_glView;
    if (view && atomic_load(&view->_alive)) {
        [view enqueueRenderForce:YES];
    }
}

void kino_macgl_set_svelte_hud(bool visible) {
    dispatch_async(dispatch_get_main_queue(), ^{
        WKWebView *wk = g_wkWebView;
        if (wk) {
            @try {
                [wk setValue:@NO forKey:@"drawsBackground"];
            } @catch (NSException *ignored) {
                (void)ignored;
            }
            [wk setHidden:!visible];
        }
    });
}

void kino_macgl_set_cursor_hidden(bool hidden) {
    dispatch_async(dispatch_get_main_queue(), ^{
        kino_set_cursor_hidden_main(hidden);
    });
}
