// macOS Now Playing & Media Keys bridge for Kino.
//
// Exposes playback metadata and state to macOS Control Center / Lock Screen via
// MPNowPlayingInfoCenter and handles hardware media keys / Control Center
// transport buttons via MPRemoteCommandCenter.

#import <Foundation/Foundation.h>
#import <MediaPlayer/MediaPlayer.h>
#include <math.h>
#include <stdbool.h>
#include <stdint.h>

enum {
    KINO_MEDIA_CMD_PLAY = 1,
    KINO_MEDIA_CMD_PAUSE = 2,
    KINO_MEDIA_CMD_TOGGLE = 3,
    KINO_MEDIA_CMD_STOP = 4,
    KINO_MEDIA_CMD_NEXT = 5,
    KINO_MEDIA_CMD_SEEK = 6,
};

extern void kino_media_on_command(int32_t cmd_id, double arg);

void kino_media_start(void) {
    dispatch_async(dispatch_get_main_queue(), ^{
        static BOOL registered = NO;
        if (registered) {
            return;
        }
        registered = YES;

        MPRemoteCommandCenter *center = [MPRemoteCommandCenter sharedCommandCenter];

        center.playCommand.enabled = YES;
        [center.playCommand addTargetWithHandler:^MPRemoteCommandHandlerStatus(MPRemoteCommandEvent * _Nonnull event) {
            (void)event;
            kino_media_on_command(KINO_MEDIA_CMD_PLAY, 0.0);
            return MPRemoteCommandHandlerStatusSuccess;
        }];

        center.pauseCommand.enabled = YES;
        [center.pauseCommand addTargetWithHandler:^MPRemoteCommandHandlerStatus(MPRemoteCommandEvent * _Nonnull event) {
            (void)event;
            kino_media_on_command(KINO_MEDIA_CMD_PAUSE, 0.0);
            return MPRemoteCommandHandlerStatusSuccess;
        }];

        center.togglePlayPauseCommand.enabled = YES;
        [center.togglePlayPauseCommand addTargetWithHandler:^MPRemoteCommandHandlerStatus(MPRemoteCommandEvent * _Nonnull event) {
            (void)event;
            kino_media_on_command(KINO_MEDIA_CMD_TOGGLE, 0.0);
            return MPRemoteCommandHandlerStatusSuccess;
        }];

        center.stopCommand.enabled = YES;
        [center.stopCommand addTargetWithHandler:^MPRemoteCommandHandlerStatus(MPRemoteCommandEvent * _Nonnull event) {
            (void)event;
            kino_media_on_command(KINO_MEDIA_CMD_STOP, 0.0);
            return MPRemoteCommandHandlerStatusSuccess;
        }];

        center.nextTrackCommand.enabled = NO;
        [center.nextTrackCommand addTargetWithHandler:^MPRemoteCommandHandlerStatus(MPRemoteCommandEvent * _Nonnull event) {
            (void)event;
            kino_media_on_command(KINO_MEDIA_CMD_NEXT, 0.0);
            return MPRemoteCommandHandlerStatusSuccess;
        }];

        center.changePlaybackPositionCommand.enabled = YES;
        [center.changePlaybackPositionCommand addTargetWithHandler:^MPRemoteCommandHandlerStatus(MPRemoteCommandEvent * _Nonnull event) {
            if ([event isKindOfClass:[MPChangePlaybackPositionCommandEvent class]]) {
                MPChangePlaybackPositionCommandEvent *posEvent = (MPChangePlaybackPositionCommandEvent *)event;
                kino_media_on_command(KINO_MEDIA_CMD_SEEK, posEvent.positionTime);
                return MPRemoteCommandHandlerStatusSuccess;
            }
            return MPRemoteCommandHandlerStatusCommandFailed;
        }];
    });
}

void kino_media_update(
    const char *title,
    const char *artist,
    double duration,
    double position,
    double rate,
    bool paused,
    bool has_next
) {
    NSString *nsTitle = (title != NULL && title[0] != '\0')
        ? [NSString stringWithUTF8String:title]
        : nil;
    NSString *nsArtist = (artist != NULL && artist[0] != '\0')
        ? [NSString stringWithUTF8String:artist]
        : nil;

    dispatch_async(dispatch_get_main_queue(), ^{
        NSMutableDictionary<NSString *, id> *info = [NSMutableDictionary dictionary];

        if (nsTitle != nil && nsTitle.length > 0) {
            info[MPMediaItemPropertyTitle] = nsTitle;
        }
        if (nsArtist != nil && nsArtist.length > 0) {
            info[MPMediaItemPropertyArtist] = nsArtist;
        }
        if (isfinite(duration) && duration > 0.0) {
            info[MPMediaItemPropertyPlaybackDuration] = @(duration);
        }
        if (isfinite(position) && position >= 0.0) {
            info[MPNowPlayingInfoPropertyElapsedPlaybackTime] = @(position);
        }

        double effectiveRate = paused
            ? 0.0
            : ((isfinite(rate) && rate > 0.0) ? rate : 1.0);
        info[MPNowPlayingInfoPropertyPlaybackRate] = @(effectiveRate);

        MPNowPlayingInfoCenter *nowPlaying = [MPNowPlayingInfoCenter defaultCenter];
        nowPlaying.nowPlayingInfo = info;
        nowPlaying.playbackState = paused
            ? MPNowPlayingPlaybackStatePaused
            : MPNowPlayingPlaybackStatePlaying;

        MPRemoteCommandCenter *commands = [MPRemoteCommandCenter sharedCommandCenter];
        commands.nextTrackCommand.enabled = has_next ? YES : NO;
    });
}

void kino_media_clear(void) {
    dispatch_async(dispatch_get_main_queue(), ^{
        MPNowPlayingInfoCenter *nowPlaying = [MPNowPlayingInfoCenter defaultCenter];
        nowPlaying.nowPlayingInfo = nil;
        nowPlaying.playbackState = MPNowPlayingPlaybackStateStopped;

        MPRemoteCommandCenter *commands = [MPRemoteCommandCenter sharedCommandCenter];
        commands.nextTrackCommand.enabled = NO;
    });
}
