-- Kino Native Player UI & OSD Renderer (libmpv / ASS)
--
-- Performance architecture:
-- - Observer-driven property cache `P` (zero `mp.get_property` calls inside draw).
-- - Coalesced render scheduler (`schedule_draw`) with `last_ass` output diffing:
--   0 OSD calls when the HUD is hidden or unchanged.
-- - Throttled keyframe scrubbing during timeline drags + exact seek on release.
-- - Smooth cubic-eased HUD fade transitions (respecting reduce-motion).
--
-- Visual language:
-- - Kino "DroppedNeedle" editorial cinema style: obsidian surfaces, 1px hairline
--   borders, monospace uppercase silk labels, tabular timecodes + end-time clock,
--   theme-matched accent highlights.

local mp = require "mp"
local utils = require "mp.utils"

pcall(function() mp.set_property_native("window-dragging", false) end)

-- Theme colors in ASS BBGGRR format (updated dynamically from user-data/jf/palette).
local WHITE     = "F2F4F4"
local DIM       = "B8BCBC"
local MUTED     = "929290"
local BLACK     = "000000"
local ACCENT    = "ECF0F0"
local ACCENT_HI = "FFFFFF"
local PANEL     = "0C0C0B"
local ELEVATED  = "161615"
local BORDER    = "2B2B2A"

local PALETTE_KEY       = "user-data/jf/palette"
local FULLSCREEN_KEY    = "user-data/jf/fullscreen"
local TITLE_KEY         = "user-data/jf/title"
local SUBTITLE_KEY      = "user-data/jf/subtitle"
local HAS_NEXT_KEY      = "user-data/jf/has-next"
local NEXT_TITLE_KEY    = "user-data/jf/next-title"
local NEXT_SUBTITLE_KEY = "user-data/jf/next-subtitle"
local NEXT_REQ_KEY      = "user-data/jf/next"
local LOADING_NEXT_KEY  = "user-data/jf/loading-next"
local MODE_KEY          = "user-data/jf/playback-mode"
local SEGMENTS_KEY      = "user-data/jf/segments"
local SUB_SEARCH_KEY    = "user-data/jf/sub-search"
local SUB_RESULTS_KEY   = "user-data/jf/sub-results"
local MINI_KEY          = "user-data/jf/mini"
local REDUCE_MOTION_KEY = "user-data/jf/reduce-motion"
local DRAGGING_KEY      = "user-data/jf/dragging"
local DRAG_POS_KEY      = "user-data/jf/drag-pos"
local LUA_ENABLED_KEY   = "user-data/jf/lua-enabled"
local HUD_SWITCH_KEY    = "user-data/jf/hud-switch"
local HUD_VISIBLE_KEY   = "user-data/jf/hud-visible"

local HIDE_AFTER = 3.0
local TOAST_SECONDS = 1.6
local MENU_ROW = 38
local MENU_HEAD = 40
local MENU_FOOT = 36
local MENU_MAX = 8
local SPEEDS = { 0.5, 0.75, 1.0, 1.25, 1.5, 1.75, 2.0 }

-- Shared border-radius scale matching src/app.css (--radius-sm/md/lg).
local R_SM = 2 -- badges, steppers, menu items, close chips
local R_MD = 4 -- buttons, tooltips, CTAs
local R_LG = 6 -- dock, panels, popovers, cards, toasts

-- Cached player properties populated exclusively by mpv observers.
local P = {
  lua_enabled = true,
  pos = 0,
  dur = 0,
  paused = false,
  buffering = false,
  volume = 100,
  muted = false,
  speed = 1.0,
  sid = "no",
  aid = "",
  sub_delay = 0,
  sub_scale = 1.0,
  sub_pos = 100,
  tracks_sub = {},
  tracks_audio = {},
  cache_dur = 0,
  video_params = nil,
  audio_params = nil,
  video_codec = "",
  audio_codec = "",
  hwdec_current = "",
  fps = 0,
  container_fps = 0,
  dropped_frames = 0,
  avsync = 0,
  media_title = "",
  title = "",
  subtitle = "",
  mode = "Direct Play",
  has_next = false,
  next_title = "",
  next_subtitle = "",
  loading_next = false,
  segments = {},
  fullscreen = false,
  mini = false,
  reduce_motion = false,
}

-- UI interaction & animation state.
local S = {
  visible = false,
  hud_alpha = 0,
  ready = false,
  menu = nil,
  menu_cursor = 1,
  menu_scroll = 0,
  menu_hover_row = nil,
  menu_list_drag = nil,
  menu_pos = nil,
  menu_move = nil,
  drag = nil,
  scrub_frac = nil,
  hover_id = nil,
  hover_seek = false,
  hover_vol = false,
  info = false,
  show_remaining = false,
  dismissed_next = false,
  toast = nil,
  toast_icon = nil,
  spin = 0,
  sub_token = nil,
  sub_loading = false,
  sub_data = nil,
  w = 1280,
  h = 720,
  mx = -1,
  my = -1,
}

-- Render scheduler & diffing state.
local last_ass = nil
local last_w = 0
local last_h = 0
local dirty = false
local render_timer = nil
local last_draw_time = 0
local last_drag_seek_time = 0
local fade_timer = nil

-- ---------------------------------------------------------------------------
-- Utilities
-- ---------------------------------------------------------------------------

local function clamp(v, lo, hi)
  if v < lo then return lo end
  if v > hi then return hi end
  return v
end

local function op(v)
  v = clamp(v, 0, 1)
  return math.floor((1 - v) * 255 + 0.5)
end

local function clean_prop_str(v)
  if type(v) == "string" then
    return (v:gsub('^"', ''):gsub('"$', ''))
  end
  if v == nil then return "" end
  return tostring(v)
end

local function jf_get(key)
  local v = mp.get_property_native(key)
  if v == nil then v = mp.get_property(key) end
  return clean_prop_str(v)
end

local function apply_palette_raw(raw)
  if not raw or raw == "" then return end
  local parts = {}
  for part in string.gmatch(raw, "[^,]+") do
    parts[#parts + 1] = part
  end
  local function hex(rgb)
    rgb = string.upper(rgb or "")
    if #rgb ~= 6 then return nil end
    local r, g, b = rgb:sub(1, 2), rgb:sub(3, 4), rgb:sub(5, 6)
    return b .. g .. r
  end
  ACCENT    = hex(parts[1]) or ACCENT
  ACCENT_HI = hex(parts[2]) or ACCENT_HI
  PANEL     = hex(parts[3]) or PANEL
  ELEVATED  = hex(parts[4]) or ELEVATED
  BORDER    = hex(parts[5]) or BORDER
  WHITE     = hex(parts[6]) or WHITE
  DIM       = hex(parts[7]) or DIM
  MUTED     = hex(parts[8]) or MUTED
end

local function parse_segments_raw(raw)
  local out = {}
  if not raw or raw == "" then return out end
  for part in string.gmatch(raw, "[^;]+") do
    local kind, s, e = string.match(part, "^([^:]+):([%d%.]+):([%d%.]+)$")
    if kind then
      local a, b = tonumber(s), tonumber(e)
      if a and b and b > a then
        out[#out + 1] = { kind = kind:lower(), start = a, ["end"] = b }
      end
    end
  end
  return out
end

local function fmt(sec)
  if not sec or sec ~= sec or sec < 0 then sec = 0 end
  sec = math.floor(sec + 0.5)
  local h = math.floor(sec / 3600)
  local m = math.floor((sec % 3600) / 60)
  local s = sec % 60
  if h > 0 then
    return string.format("%d:%02d:%02d", h, m, s)
  end
  return string.format("%d:%02d", m, s)
end

local function fmt_signed(sec)
  local sign = sec >= 0 and "+" or "-"
  return sign .. fmt(math.abs(sec))
end

local function num(v)
  return string.format("%.1f", v)
end

local function speed_label(sp)
  sp = sp or 1.0
  if math.abs(sp - math.floor(sp + 0.5)) < 0.001 then
    return string.format("%dx", math.floor(sp + 0.5))
  end
  local s = string.format("%.2f", sp):gsub("0+$", ""):gsub("%.$", "")
  return s .. "x"
end

local function clean_text(str)
  if not str then return "" end
  local out = tostring(str)
  out = out:gsub("[{}\r\n\t]", " ")
  out = out:gsub("\\", "/")
  out = out:gsub("%s+", " ")
  out = out:gsub("^%s+", ""):gsub("%s+$", "")
  return out
end

local function utf8_chars(s)
  local chars = {}
  local i = 1
  local n = #s
  while i <= n do
    local b = string.byte(s, i)
    local len = 1
    if b >= 240 then len = 4
    elseif b >= 224 then len = 3
    elseif b >= 192 then len = 2
    end
    if i + len - 1 > n then len = 1 end
    chars[#chars + 1] = string.sub(s, i, i + len - 1)
    i = i + len
  end
  return chars
end

local function char_width(ch, size, bold, mono)
  if ch == "·" or ch == "•" then return size * 0.42 end
  if ch == "…" then return size * 0.78 end
  local b = string.byte(ch, 1)
  if b and b >= 128 then
    if #ch >= 3 then return size * 0.96 end
    return size * 0.55
  end
  if mono then return size * 0.60 end
  if ch == " " then return size * 0.28 end
  if ch:match("[%.,:;'!|/%-]") then return size * 0.30 end
  if ch:match("[A-Z]") then return size * (bold and 0.64 or 0.60) end
  if ch:match("[0-9]") then return size * (bold and 0.60 or 0.56) end
  if ch:match("[ijltI]") then return size * 0.27 end
  if ch:match("[mwMW]") then return size * (bold and 0.82 or 0.78) end
  return size * (bold and 0.56 or 0.52)
end

local function text_width(s, size, bold, mono)
  local w = 0
  for _, ch in ipairs(utf8_chars(s)) do
    w = w + char_width(ch, size, bold, mono)
  end
  return w
end

local function fit_text(s, max_px, size, bold, mono)
  if not s or s == "" or max_px <= 0 then return "" end
  local chars = utf8_chars(s)
  local total = 0
  for _, ch in ipairs(chars) do
    total = total + char_width(ch, size, bold, mono)
  end
  if total <= max_px then return s end
  local ell = "…"
  local ellw = char_width(ell, size, bold, mono)
  if max_px <= ellw then return ell end
  local limit = max_px - ellw
  local out = {}
  local w = 0
  for _, ch in ipairs(chars) do
    local cw = char_width(ch, size, bold, mono)
    if w + cw > limit then break end
    out[#out + 1] = ch
    w = w + cw
  end
  if #out == 0 then return ell end
  return table.concat(out) .. ell
end

-- ---------------------------------------------------------------------------
-- Drawing primitives
-- ---------------------------------------------------------------------------

local function rrect(w, h, r)
  if w < 1 then w = 1 end
  if h < 1 then h = 1 end
  r = math.max(0, math.min(r or 0, w / 2, h / 2))
  if r <= 0.01 then
    return "m 0 0 l " .. num(w) .. " 0 l " .. num(w) .. " " .. num(h) .. " l 0 " .. num(h)
  end
  local c = r * 0.5522847498
  local parts = {
    "m", num(r), "0",
    "l", num(w - r), "0",
    "b", num(w - r + c), "0", num(w), num(r - c), num(w), num(r),
    "l", num(w), num(h - r),
    "b", num(w), num(h - r + c), num(w - r + c), num(h), num(w - r), num(h),
    "l", num(r), num(h),
    "b", num(r - c), num(h), "0", num(h - r + c), "0", num(h - r),
    "l", "0", num(r),
    "b", "0", num(r - c), num(r - c), "0", num(r), "0"
  }
  return table.concat(parts, " ")
end

local function shape(x, y, path, color, alpha)
  return string.format(
    "{\\an7\\pos(%d,%d)\\p1\\c&H%s&\\1a&H%02X&\\bord0\\shad0}%s{\\p0}",
    math.floor(x + 0.5), math.floor(y + 0.5), color, alpha, path
  )
end

local function stroked_box(x, y, w, h, r, fill_color, fill_alpha, border_color, border_alpha, border_w)
  return string.format(
    "{\\an7\\pos(%d,%d)\\p1\\c&H%s&\\1a&H%02X&\\3c&H%s&\\3a&H%02X&\\bord%s\\shad0}%s{\\p0}",
    math.floor(x + 0.5), math.floor(y + 0.5),
    fill_color, fill_alpha, border_color, border_alpha,
    num(border_w or 1), rrect(w, h, r)
  )
end

local function box(x, y, w, h, r, color, alpha)
  return shape(x, y, rrect(w, h, r), color, alpha)
end

local function filled_poly(points, color, alpha)
  if #points < 3 then return "" end
  local minx, miny = points[1][1], points[1][2]
  for i = 2, #points do
    if points[i][1] < minx then minx = points[i][1] end
    if points[i][2] < miny then miny = points[i][2] end
  end
  local parts = {}
  for i, p in ipairs(points) do
    local x, y = p[1] - minx, p[2] - miny
    parts[#parts + 1] = (i == 1 and "m " or "l ") .. num(x) .. " " .. num(y)
  end
  return shape(minx, miny, table.concat(parts, " "), color, alpha)
end

local function disc(cx, cy, r, color, alpha)
  return box(cx - r, cy - r, r * 2, r * 2, r, color, alpha)
end

local function ring_circle(cx, cy, r, fill_color, fill_alpha, border_color, border_alpha, bw)
  return stroked_box(cx - r, cy - r, r * 2, r * 2, r, fill_color, fill_alpha, border_color, border_alpha, bw)
end

local function stroke_segment(x1, y1, x2, y2, t, color, alpha)
  local dx, dy = x2 - x1, y2 - y1
  local len = math.sqrt(dx * dx + dy * dy)
  if len < 0.001 then return "" end
  local nx, ny = -dy / len * t / 2, dx / len * t / 2
  return filled_poly({
    { x1 + nx, y1 + ny },
    { x2 + nx, y2 + ny },
    { x2 - nx, y2 - ny },
    { x1 - nx, y1 - ny }
  }, color, alpha)
end

local function stroke_polyline(points, t, color, alpha, round_caps)
  local out = {}
  for i = 1, #points - 1 do
    local a, b = points[i], points[i + 1]
    local seg = stroke_segment(a[1], a[2], b[1], b[2], t, color, alpha)
    if seg ~= "" then out[#out + 1] = seg end
  end
  if round_caps then
    for _, p in ipairs(points) do
      out[#out + 1] = disc(p[1], p[2], t / 2, color, alpha)
    end
  end
  return table.concat(out, "\n")
end

local function arc_ribbon(cx, cy, r, t, a0, a1, color, alpha, mirror_x)
  local R = r + t / 2
  local span = math.abs(a1 - a0)
  local steps = math.max(4, math.ceil(span / (math.pi * 2) * 28))
  local sx = mirror_x and -1 or 1
  local outer, inner = {}, {}
  for i = 0, steps do
    local a = a0 + (a1 - a0) * (i / steps)
    local c, s = math.cos(a), math.sin(a)
    outer[#outer + 1] = { cx + sx * R * c, cy + R * s }
    inner[#inner + 1] = { cx + sx * (R - t) * c, cy + (R - t) * s }
  end
  local pts = {}
  for i = 1, #outer do pts[#pts + 1] = outer[i] end
  for i = #inner, 1, -1 do pts[#pts + 1] = inner[i] end
  return filled_poly(pts, color, alpha)
end

local function text_an(an, x, y, size, color, alpha, s, bold, mono, spacing)
  local tags = string.format(
    "\\an%d\\pos(%d,%d)\\fs%d\\c&H%s&\\1a&H%02X&\\bord0\\shad0%s",
    an, math.floor(x + 0.5), math.floor(y + 0.5), size, color, alpha,
    bold and "\\b1" or "\\b0"
  )
  if mono then tags = tags .. "\\fnmonospace" end
  if spacing and spacing ~= 0 then
    tags = tags .. string.format("\\fsp%s", num(spacing))
  end
  return "{" .. tags .. "}" .. s
end

local function text(x, y, size, color, alpha, s, bold, mono, spacing)
  return text_an(7, x, y, size, color, alpha, s, bold, mono, spacing)
end

local function vgrad(x, y, w, h, color, top_op, bot_op, steps, power)
  steps = steps or 10
  power = power or 1.3
  local out = {}
  local bh = h / steps
  for i = 0, steps - 1 do
    local t = i / (steps - 1)
    local k = t ^ power
    local v = top_op + (bot_op - top_op) * k
    if v > 0.005 then
      out[#out + 1] = box(x, y + bh * i, w, bh + 0.8, 0, color, op(v))
    end
  end
  return table.concat(out, "\n")
end

-- ---------------------------------------------------------------------------
-- Crisp vector icons (all alpha-aware for smooth HUD fading)
-- ---------------------------------------------------------------------------

local function icon_back(cx, cy, color, a)
  return stroke_polyline({
    { cx + 1, cy - 5.5 },
    { cx - 5, cy },
    { cx + 1, cy + 5.5 }
  }, 1.8, color, a, true)
    .. "\n" .. stroke_segment(cx - 4.5, cy, cx + 6.5, cy, 1.8, color, a)
end

local function icon_play(cx, cy, color, a)
  return filled_poly({
    { cx - 4.5, cy - 6.8 },
    { cx + 7.2, cy },
    { cx - 4.5, cy + 6.8 }
  }, color, a)
end

local function icon_play_big(cx, cy, color, a)
  return filled_poly({
    { cx - 7.5, cy - 11.5 },
    { cx + 12.5, cy },
    { cx - 7.5, cy + 11.5 }
  }, color, a)
end

local function icon_pause(cx, cy, color, a)
  return box(cx - 5.8, cy - 6.8, 3.8, 13.6, 1.3, color, a)
    .. "\n" .. box(cx + 2.0, cy - 6.8, 3.8, 13.6, 1.3, color, a)
end

local function icon_next(cx, cy, color, a)
  return filled_poly({
    { cx - 6.5, cy - 5.8 },
    { cx + 3.2, cy },
    { cx - 6.5, cy + 5.8 }
  }, color, a)
    .. "\n" .. box(cx + 4.4, cy - 5.8, 2.3, 11.6, 0.9, color, a)
end

local function icon_ff_small(cx, cy, color, a)
  return filled_poly({
    { cx - 5.5, cy - 4.2 },
    { cx - 0.2, cy },
    { cx - 5.5, cy + 4.2 }
  }, color, a)
    .. "\n" .. filled_poly({
      { cx + 0.5, cy - 4.2 },
      { cx + 5.8, cy },
      { cx + 0.5, cy + 4.2 }
    }, color, a)
end

local function icon_close_small(cx, cy, color, a)
  return stroke_segment(cx - 4, cy - 4, cx + 4, cy + 4, 1.5, color, a)
    .. "\n" .. stroke_segment(cx - 4, cy + 4, cx + 4, cy - 4, 1.5, color, a)
end

local function icon_skip10(cx, cy, forward, color, a)
  local sx = forward and 1 or -1
  local r, t = 7.0, 1.65
  local a0 = math.rad(-15)
  local a1 = math.rad(295)
  local ring = arc_ribbon(cx, cy, r, t, a0, a1, color, a, not forward)

  local ex = cx + sx * r * math.cos(a1)
  local ey = cy + r * math.sin(a1)
  local dx = sx * (-math.sin(a1))
  local dy = math.cos(a1)
  local bx = ex - dx * 0.9
  local by = ey - dy * 0.9
  local px, py = -dy, dx
  local head = filled_poly({
    { ex + dx * 3.6, ey + dy * 3.6 },
    { bx + px * 2.5, by + py * 2.5 },
    { bx - px * 2.5, by - py * 2.5 }
  }, color, a)

  return ring .. "\n" .. head .. "\n"
    .. text_an(5, cx, cy + 0.6, 8, color, a, "10", true, false)
end

local function icon_speaker(cx, cy, color, level, muted, a)
  local parts = {
    filled_poly({
      { cx - 8.2, cy - 3.0 },
      { cx - 4.8, cy - 3.0 },
      { cx - 1.0, cy - 6.2 },
      { cx - 1.0, cy + 6.2 },
      { cx - 4.8, cy + 3.0 },
      { cx - 8.2, cy + 3.0 }
    }, color, a)
  }
  if muted then
    parts[#parts + 1] = stroke_segment(cx + 2, cy - 3, cx + 7, cy + 3, 1.6, ACCENT_HI, a)
    parts[#parts + 1] = stroke_segment(cx + 2, cy + 3, cx + 7, cy - 3, 1.6, ACCENT_HI, a)
    return table.concat(parts, "\n")
  end
  if level >= 1 then
    parts[#parts + 1] = arc_ribbon(cx - 1.2, cy, 4.2, 1.45, math.rad(-46), math.rad(46), color, a, false)
  end
  if level >= 2 then
    parts[#parts + 1] = arc_ribbon(cx - 1.2, cy, 7.2, 1.45, math.rad(-44), math.rad(44), color, a, false)
  end
  return table.concat(parts, "\n")
end

-- Distinct audio-tracks icon (clean equalizer waveform — visually distinct from Volume).
local function icon_audio_tracks(cx, cy, color, a)
  return table.concat({
    box(cx - 6.8, cy - 2.5, 2.0, 5.0, 1.0, color, a),
    box(cx - 2.8, cy - 6.0, 2.0, 12.0, 1.0, color, a),
    box(cx + 1.2, cy - 4.0, 2.0, 8.0, 1.0, color, a),
    box(cx + 5.2, cy - 2.0, 2.0, 4.0, 1.0, color, a),
  }, "\n")
end

-- Crisp framed CC badge vector icon.
local function icon_cc(cx, cy, active, color, a)
  local c = active and ACCENT_HI or color
  local fill_a = active and op(0.18 * (1 - a / 255)) or 255
  local frame = stroked_box(cx - 10, cy - 7, 20, 14, 3.2, ACCENT, fill_a, c, a, 1.35)
  local txt = text_an(5, cx + 0.3, cy + 0.4, 9, c, a, "CC", true, true, 0.4)
  return frame .. "\n" .. txt
end

local function icon_fullscreen(cx, cy, exiting, color, a)
  local pts
  if exiting then
    pts = {
      { { cx - 6, cy - 2.5 }, { cx - 2.5, cy - 2.5 }, { cx - 2.5, cy - 6 } },
      { { cx + 6, cy - 2.5 }, { cx + 2.5, cy - 2.5 }, { cx + 2.5, cy - 6 } },
      { { cx - 6, cy + 2.5 }, { cx - 2.5, cy + 2.5 }, { cx - 2.5, cy + 6 } },
      { { cx + 6, cy + 2.5 }, { cx + 2.5, cy + 2.5 }, { cx + 2.5, cy + 6 } }
    }
  else
    pts = {
      { { cx - 6, cy - 1.5 }, { cx - 6, cy - 6 }, { cx - 1.5, cy - 6 } },
      { { cx + 6, cy - 1.5 }, { cx + 6, cy - 6 }, { cx + 1.5, cy - 6 } },
      { { cx - 6, cy + 1.5 }, { cx - 6, cy + 6 }, { cx - 1.5, cy + 6 } },
      { { cx + 6, cy + 1.5 }, { cx + 6, cy + 6 }, { cx + 1.5, cy + 6 } }
    }
  end
  local out = {}
  for _, line in ipairs(pts) do
    out[#out + 1] = stroke_polyline(line, 1.7, color, a, true)
  end
  return table.concat(out, "\n")
end

local function icon_check(cx, cy, color, a)
  return stroke_polyline({
    { cx - 4.2, cy + 0.4 },
    { cx - 1.3, cy + 3.3 },
    { cx + 4.4, cy - 3.3 }
  }, 1.8, color, a, true)
end

local function icon_info(cx, cy, color, a)
  return ring_circle(cx, cy, 7.2, PANEL, 255, color, a, 1.35)
    .. "\n" .. disc(cx, cy - 3.3, 1.05, color, a)
    .. "\n" .. box(cx - 0.9, cy - 0.9, 1.8, 5.2, 0.9, color, a)
end

local function icon_mini(cx, cy, color, active, a)
  local c = active and ACCENT_HI or color
  local frame = stroked_box(cx - 7, cy - 5.5, 14, 11, 2.0, PANEL, 255, c, a, 1.4)
  local pane = box(cx + 0.5, cy + 0.3, 5.2, 3.8, 0.9, c, a)
  return frame .. "\n" .. pane
end

-- ---------------------------------------------------------------------------
-- Cached metadata / stream helpers
-- ---------------------------------------------------------------------------

local function segment_at_time(t)
  for _, seg in ipairs(P.segments) do
    if t >= seg.start and t <= seg["end"] then
      if seg.kind == "intro" or seg.kind == "opening" then return "Intro"
      elseif seg.kind == "recap" then return "Recap"
      elseif seg.kind == "commercial" then return "Ad"
      elseif seg.kind == "preview" then return "Preview"
      elseif seg.kind == "outro" or seg.kind == "credits" or seg.kind == "ending" then return "Credits"
      end
    end
  end
  return nil
end

local function track_parts(track)
  local main
  if track.title and track.title ~= "" then
    main = clean_text(track.title)
  elseif track.lang and track.lang ~= "" then
    main = string.upper(clean_text(track.lang))
  else
    main = "Track " .. tostring(track.id)
  end
  local meta = {}
  if track.lang and track.lang ~= "" and track.title and track.title ~= "" then
    local upper = string.upper(clean_text(track.lang))
    if not main:upper():find(upper, 1, true) then
      meta[#meta + 1] = upper
    end
  end
  if track["demux-channel-count"] and track["demux-channel-count"] > 0 then
    local ch = track["demux-channel-count"]
    if ch == 6 then meta[#meta + 1] = "5.1"
    elseif ch == 8 then meta[#meta + 1] = "7.1"
    elseif ch == 2 then meta[#meta + 1] = "2.0"
    end
  end
  if track.forced then meta[#meta + 1] = "Forced" end
  if track.default then meta[#meta + 1] = "Default" end
  if track.external then meta[#meta + 1] = "Ext" end
  return main, table.concat(meta, " · ")
end

local function format_track_label(track)
  local main, meta = track_parts(track)
  return meta ~= "" and (main .. " · " .. meta) or main
end

local function real_title()
  local title = P.title
  if title == "" then
    local mt = P.media_title or ""
    if mt:find("^https?://") or mt:find("static=", 1, true) or mt:find("/Videos/", 1, true) then
      mt = ""
    end
    title = mt
  end
  title = clean_text(title)
  return title ~= "" and title or "Now Playing"
end

local function current_track_label(kind)
  local list = kind == "sub" and P.tracks_sub or P.tracks_audio
  local cur = kind == "sub" and P.sid or P.aid
  if kind == "sub" and (cur == nil or cur == "no" or cur == "") then
    return "Off"
  end
  for _, track in ipairs(list) do
    if tostring(track.id) == tostring(cur) then
      return format_track_label(track)
    end
  end
  return kind == "audio" and "Default" or "Off"
end

local function is_hdr_stream()
  local vp = P.video_params
  if type(vp) ~= "table" then return false end
  local gamma = vp.gamma or ""
  local primaries = vp.primaries or ""
  return gamma == "pq" or gamma == "hlg" or primaries == "bt.2020"
end

local function resolution_badge()
  local vp = P.video_params
  if type(vp) ~= "table" then return nil end
  local w, h = vp.w or 0, vp.h or 0
  if w <= 0 or h <= 0 then return nil end
  local res
  if w >= 3600 or h >= 2000 then res = "4K"
  elseif w >= 2400 or h >= 1350 then res = "1440P"
  elseif w >= 1800 or h >= 1000 then res = "1080P"
  elseif w >= 1200 or h >= 680 then res = "720P"
  else res = tostring(h) .. "P"
  end
  if is_hdr_stream() then
    return res .. " HDR", true
  end
  return res, false
end

local function end_clock_text(pos, dur, speed)
  if dur <= 0 or dur >= 1e9 then return "" end
  local rem = math.max(0, dur - pos) / math.max(0.25, speed or 1.0)
  local finish = os.time() + math.floor(rem + 0.5)
  local t = os.date("*t", finish)
  if not t then return "" end
  return string.format("Ends %02d:%02d", t.hour, t.min)
end

local function time_display(pos, dur)
  local left = fmt(pos)
  if dur > 0 and dur < 1e9 then
    local right = S.show_remaining and ("-" .. fmt(math.max(0, dur - pos))) or fmt(dur)
    return left .. " / " .. right
  end
  return left
end

local function telemetry_sections()
  local vp = P.video_params or {}
  local ap = P.audio_params or {}
  local video_str = ""
  if vp.w and vp.h and vp.w > 0 and vp.h > 0 then
    video_str = tostring(vp.w) .. "×" .. tostring(vp.h)
    if P.video_codec ~= "" then
      video_str = video_str .. " · " .. string.upper(clean_text(P.video_codec))
    end
    if is_hdr_stream() then
      video_str = video_str .. " · HDR"
    end
  end
  local fps_val = (P.fps and P.fps > 0 and P.fps < 1000) and P.fps
    or ((P.container_fps and P.container_fps > 0 and P.container_fps < 1000) and P.container_fps or 0)
  local fps_str = fps_val > 0 and string.format("%.2f fps", fps_val) or "—"
  local hw_str = (P.hwdec_current ~= "" and P.hwdec_current ~= "no")
    and ("HW · " .. clean_text(P.hwdec_current)) or "Software"
  local audio_str = ""
  if P.audio_codec ~= "" then
    audio_str = string.upper(clean_text(P.audio_codec))
    if ap.channels and ap.channels ~= "" then
      audio_str = audio_str .. " · " .. clean_text(ap.channels)
    end
    if ap.samplerate and ap.samplerate > 0 then
      audio_str = audio_str .. string.format(" · %.0f kHz", ap.samplerate / 1000)
    end
  else
    audio_str = current_track_label("audio")
  end

  local stream_rows = {
    { "Mode", P.mode ~= "" and P.mode or "Direct Play" },
    { "Video", video_str ~= "" and video_str or "—" },
    { "Decoder", hw_str },
    { "Frame Rate", fps_str },
    { "Audio", audio_str },
    { "Subtitles", current_track_label("sub") },
  }
  local engine_rows = {
    { "Buffer", string.format("%.1fs cached", math.max(0, P.cache_dur or 0)) },
    { "Dropped", tostring(math.floor(P.dropped_frames or 0)) .. " frames" },
    { "A/V Sync", string.format("%+.1f ms", (P.avsync or 0) * 1000) },
    { "Speed", speed_label(P.speed) },
    { "Sub Delay", string.format("%+.1fs", P.sub_delay or 0) },
  }
  return stream_rows, engine_rows
end

-- ---------------------------------------------------------------------------
-- Skip Intro / Recap / Up Next logic
-- ---------------------------------------------------------------------------

local function skip_info()
  local pos = P.pos
  for _, seg in ipairs(P.segments) do
    if pos >= seg.start - 0.5 and pos < seg["end"] - 0.5 then
      if seg.kind == "recap" then
        return { label = "Skip Recap", target = seg["end"], kind = "skip" }
      elseif seg.kind == "intro" or seg.kind == "opening" then
        return { label = "Skip Intro", target = seg["end"], kind = "skip" }
      elseif seg.kind == "commercial" then
        return { label = "Skip Ad", target = seg["end"], kind = "skip" }
      elseif seg.kind == "preview" then
        return { label = "Skip Preview", target = seg["end"], kind = "skip" }
      elseif (seg.kind == "outro" or seg.kind == "credits" or seg.kind == "ending")
        and not P.has_next and P.dur > 0 and seg["end"] < P.dur - 5 then
        return { label = "Skip Credits", target = seg["end"], kind = "skip" }
      end
    end
  end
  return nil
end

local function overlay_action()
  local skip = skip_info()
  if skip then return skip end

  if P.has_next and not S.dismissed_next then
    local pos, dur = P.pos, P.dur
    if dur > 0 and pos > 5 then
      for _, seg in ipairs(P.segments) do
        if (seg.kind == "outro" or seg.kind == "credits" or seg.kind == "ending")
          and pos >= seg.start - 5 then
          return {
            label = "Play Next",
            title = P.next_title ~= "" and P.next_title or "Next Episode",
            subtitle = P.next_subtitle,
            kind = "next"
          }
        end
      end
      if (dur - pos) <= 65 then
        return {
          label = "Play Next",
          title = P.next_title ~= "" and P.next_title or "Next Episode",
          subtitle = P.next_subtitle,
          kind = "next"
        }
      end
    end
  end
  return nil
end

-- ---------------------------------------------------------------------------
-- Layout geometry
-- ---------------------------------------------------------------------------

local function layout()
  local w = S.w > 100 and S.w or 1280
  local h = S.h > 100 and S.h or 720
  local compact = w < 860
  local mini = w < 560
  local margin = mini and 12 or (compact and 18 or 28)
  local top_y = mini and 12 or (compact and 16 or 22)
  local btn = compact and 32 or 36
  local sbtn = compact and 30 or 32

  -- Floating bottom cinema dock geometry.
  local dock_h = mini and 68 or (compact and 76 or 84)
  local dock_mb = mini and 10 or (compact and 14 or 20)
  local dock_w = math.max(240, w - 2 * margin)
  local dock_x = margin
  local dock_y = h - dock_mb - dock_h
  local pad_x = mini and 12 or (compact and 14 or 16)

  local seek_cy = dock_y + (mini and 14 or (compact and 15 or 16))
  local row_cy = dock_y + dock_h - (mini and 26 or (compact and 29 or 32))

  local L = {
    w = w, h = h, compact = compact, mini = mini,
    margin = margin, topY = top_y, btn = btn, sbtn = sbtn,
    dock = { x = dock_x, y = dock_y, w = dock_w, h = dock_h, r = R_LG },
    seekY = seek_cy, rowY = row_cy
  }

  L.seek = {
    x = dock_x + pad_x,
    y = seek_cy - 2,
    w = math.max(100, dock_w - 2 * pad_x),
    h = 4
  }

  -- Top bar.
  L.back = { x = margin, y = top_y, w = btn, h = btn }
  L.info = { x = w - margin - btn, y = top_y, w = btn, h = btn }
  L.miniBtn = { x = L.info.x - btn - 6, y = top_y, w = btn, h = btn }

  -- Optional top-right quality badges (to the left of mini button).
  local badge_right = L.miniBtn.x - 10
  L.badges = {}
  if not compact then
    local mode_label = P.mode == "Server Transcode" and "TRANSCODE" or "DIRECT"
    local hw_on = P.hwdec_current ~= "" and P.hwdec_current ~= "no"
    local res_text, is_hdr = resolution_badge()

    local defs = {}
    if hw_on then defs[#defs + 1] = { text = "HW", accent = false } end
    defs[#defs + 1] = { text = mode_label, accent = false }
    if res_text then defs[#defs + 1] = { text = res_text, accent = is_hdr } end

    local bx = badge_right
    for _, b in ipairs(defs) do
      local bw = math.floor(text_width(b.text, 10, true, true) + 14 + 0.5)
      local bh = 22
      bx = bx - bw
      L.badges[#L.badges + 1] = {
        x = bx, y = top_y + math.floor((btn - bh) / 2),
        w = bw, h = bh, text = b.text, accent = b.accent
      }
      bx = bx - 6
    end
    badge_right = bx - 4
  end

  L.titleX = L.back.x + L.back.w + 12
  L.titleMax = math.max(100, badge_right - L.titleX - 10)
  L.eyebrowSize = compact and 10 or 11
  L.titleSize = compact and 16 or 19

  -- Bottom dock — Left cluster.
  local cur = dock_x + pad_x
  local gap = mini and 2 or (compact and 4 or 6)

  L.play = { x = cur, y = row_cy - btn / 2, w = btn, h = btn }
  cur = cur + btn + gap

  if not mini then
    L.rew = { x = cur, y = row_cy - sbtn / 2, w = sbtn, h = sbtn }
    cur = cur + sbtn + 2
    L.fwd = { x = cur, y = row_cy - sbtn / 2, w = sbtn, h = sbtn }
    cur = cur + sbtn + gap
  end

  if P.has_next and not mini then
    L.next = { x = cur, y = row_cy - sbtn / 2, w = sbtn, h = sbtn }
    cur = cur + sbtn + gap
  end

  -- Divider before volume + time.
  if not mini then
    L.div1X = cur + 2
    cur = cur + 10
  end

  L.speaker = { x = cur, y = row_cy - sbtn / 2, w = sbtn, h = sbtn }
  cur = cur + sbtn + (mini and 4 or 6)

  local volW = mini and 46 or (compact and 56 or 78)
  L.vol = { x = cur, y = row_cy - 2, w = volW, h = 4 }
  L.volHit = { x = cur - 6, y = row_cy - 14, w = volW + 12, h = 28 }
  cur = cur + volW + (mini and 8 or 14)

  -- Inline timecode right next to volume (clean cinema hierarchy).
  local disp_pos = (S.drag == "seek" and S.scrub_frac and P.dur > 0)
    and (P.dur * S.scrub_frac) or P.pos
  local time_text = time_display(disp_pos, P.dur)
  local time_fs = compact and 11 or 12
  local timeW
  if P.dur > 0 and P.dur < 1e9 then
    local ds = fmt(P.dur)
    timeW = math.max(compact and 84 or 100,
      math.floor(text_width(ds .. " / -" .. ds, time_fs, false, true) + 12 + 0.5))
  else
    timeW = math.max(54, math.floor(text_width(fmt(disp_pos), time_fs, false, true) + 12 + 0.5))
  end
  L.time = {
    x = cur, y = row_cy - 14, w = timeW, h = 28,
    label = time_text, size = time_fs
  }
  cur = cur + timeW + 8

  -- Bottom dock — Right cluster (laid out right-to-left).
  local pill_h = compact and 28 or 30
  local rx = dock_x + dock_w - pad_x
  L.full = { x = rx - sbtn, y = row_cy - sbtn / 2, w = sbtn, h = sbtn }
  rx = L.full.x - gap

  local ccW = compact and 32 or 36
  L.sub = { x = rx - ccW, y = row_cy - pill_h / 2, w = ccW, h = pill_h }
  rx = L.sub.x - gap

  L.audio = { x = rx - sbtn, y = row_cy - sbtn / 2, w = sbtn, h = sbtn }
  rx = L.audio.x - gap

  if not mini then
    local sp_text = speed_label(P.speed)
    local sp_fs = compact and 11 or 12
    local speedW = math.max(36, math.floor(text_width(sp_text, sp_fs, true, true) + 16 + 0.5))
    L.speed = {
      x = rx - speedW, y = row_cy - pill_h / 2, w = speedW, h = pill_h,
      label = sp_text, size = sp_fs
    }
    rx = L.speed.x - gap
  end

  -- Wall-clock "Ends HH:MM" readout if space permits between timecode and right cluster.
  local ends_text = (not compact and P.dur > 0) and end_clock_text(disp_pos, P.dur, P.speed) or ""
  if ends_text ~= "" then
    local ew = text_width(ends_text, 11, false, true)
    if cur + ew + 16 < rx then
      L.endsClock = { x = cur, y = row_cy, text = ends_text }
    end
  end

  -- Center paused medallion.
  local bd = compact and 60 or 72
  local bcy = math.floor(h / 2 - 12)
  L.bigplay = {
    x = w / 2 - bd / 2, y = bcy - bd / 2, w = bd, h = bd,
    cx = w / 2, cy = bcy, r = bd / 2
  }

  return L
end

local function overlay_rect(L, action)
  if not action then return nil end
  local bottom_anchor = (S.hud_alpha > 0.05) and (L.dock.y - 14) or (L.h - L.margin - 6)
  if action.kind == "next" then
    local cw = clamp(L.compact and 260 or 316, 220, L.w - 2 * L.margin)
    local ch = 96
    local x = L.w - L.margin - cw
    local y = bottom_anchor - ch
    return {
      x = x, y = y, w = cw, h = ch,
      close = { x = x + cw - 30, y = y + 8, w = 22, h = 22 },
      cta = { x = x + 14, y = y + ch - 36, w = cw - 28, h = 26 }
    }
  end
  local size = L.compact and 12 or 13
  local tw = text_width(action.label, size, true, false)
  local pw = math.floor(tw + 66 + 0.5)
  local ph = L.compact and 34 or 38
  return {
    x = L.w - L.margin - pw,
    y = bottom_anchor - ph,
    w = pw, h = ph
  }
end

local function info_rect(L, stream_count, engine_count)
  local w = clamp(L.compact and 290 or 350, 250, L.w - 32)
  local head = 38
  local sec_h = 24
  local row_h = 26
  local h = head + sec_h + stream_count * row_h + 10 + sec_h + engine_count * row_h + 12
  local x = clamp(L.info.x + L.info.w - w, 16, L.w - 16 - w)
  local y = L.info.y + L.info.h + 10
  local max_y = L.dock.y - 12 - h
  if y > max_y then y = math.max(16, max_y) end
  return { x = x, y = y, w = w, h = h, head = head, secH = sec_h, rowH = row_h }
end

-- ---------------------------------------------------------------------------
-- Popover Menus
-- ---------------------------------------------------------------------------

local function item_full_label(item)
  if item.meta and item.meta ~= "" then
    return item.label .. " · " .. item.meta
  end
  return item.label
end

local function menu_items()
  if S.menu == "sub" then
    local items = { { id = "no", label = "Off", meta = "" } }
    for _, track in ipairs(P.tracks_sub) do
      local label, meta = track_parts(track)
      items[#items + 1] = { id = track.id, label = label, meta = meta }
    end
    items[#items + 1] = { id = "__add", label = "Search subtitle plugins…", meta = "ADD" }
    local count_label = #P.tracks_sub == 1 and "1 TRACK" or (#P.tracks_sub .. " TRACKS")
    return items, P.sid or "no", "Subtitles", count_label
  elseif S.menu == "subadd" then
    local items = {}
    if S.sub_loading then
      items[#items + 1] = { id = "__loading", label = "Searching subtitle plugins…", meta = "" }
      return items, nil, "Add Subtitle", "SEARCH"
    end
    local data = S.sub_data
    local results = (data and type(data.results) == "table") and data.results or {}
    if #results == 0 then
      local message = (data and type(data.message) == "string" and data.message ~= "")
        and data.message or "No subtitles found"
      items[#items + 1] = { id = "__empty", label = clean_text(message), meta = "" }
      return items, nil, "Add Subtitle", "0 FOUND"
    end
    for idx, result in ipairs(results) do
      items[#items + 1] = {
        id = idx,
        label = clean_text(result.label or "Subtitle"),
        meta = clean_text(result.meta or ""),
        url = result.url,
        title = result.title or result.label or "",
        lang = result.lang or ""
      }
    end
    return items, nil, "Add Subtitle", tostring(#results) .. " FOUND"
  elseif S.menu == "audio" then
    local items = {}
    for _, track in ipairs(P.tracks_audio) do
      local label, meta = track_parts(track)
      items[#items + 1] = { id = track.id, label = label, meta = meta }
    end
    local count_label = #items == 1 and "1 TRACK" or (#items .. " TRACKS")
    return items, P.aid, "Audio Tracks", count_label
  elseif S.menu == "speed" then
    local items = {}
    local active_id = nil
    for _, sp in ipairs(SPEEDS) do
      if math.abs(P.speed - sp) < 0.01 then active_id = sp end
      items[#items + 1] = {
        id = sp,
        label = speed_label(sp),
        meta = (sp == 1.0) and "Normal" or ""
      }
    end
    return items, active_id, "Playback Speed", speed_label(P.speed)
  end
  return {}, nil, "", ""
end

local function menu_rect(L)
  L = L or layout()
  local items, current, title, count_label = menu_items()
  local has_sub_foot = (S.menu == "sub")
  local foot_h = has_sub_foot and (MENU_FOOT * 3) or 0
  local reserve = (S.menu and S.toast) and 44 or 0
  local avail_h = (L.dock.y - 12) - (L.topY + L.btn + 10) - reserve
  local max_rows = math.max(1, math.floor((avail_h - MENU_HEAD - foot_h - 10) / MENU_ROW))
  local rows = math.min(#items, MENU_MAX, max_rows)
  if rows < 1 then rows = 1 end

  local w = (S.menu == "subadd")
    and math.min(376, L.w - 32) or math.min(332, L.w - 32)
  local h = MENU_HEAD + rows * MENU_ROW + foot_h + 10

  local anchor = L.sub
  if S.menu == "audio" then anchor = L.audio
  elseif S.menu == "speed" and L.speed then anchor = L.speed
  end
  local x = clamp(anchor.x + anchor.w - w, 16, L.w - 16 - w)
  local y = L.dock.y - 12 - h
  local min_y = L.topY + L.btn + 10
  if y < min_y then y = min_y end
  if S.menu_pos then
    local edge = 8
    x = clamp(S.menu_pos.x, edge, math.max(edge, L.w - edge - w))
    y = clamp(S.menu_pos.y, edge, math.max(edge, L.h - edge - h))
  end

  local max_scroll = math.max(0, #items - rows)
  local cursor = clamp(S.menu_cursor or 1, 1, math.max(#items, 1))
  if cursor <= S.menu_scroll then
    S.menu_scroll = cursor - 1
  elseif cursor > S.menu_scroll + rows then
    S.menu_scroll = cursor - rows
  end
  S.menu_scroll = clamp(S.menu_scroll, 0, max_scroll)

  local sub_controls = nil
  if has_sub_foot then
    local bh = 24
    local function stepper_row(row_y)
      local by = row_y + math.floor((MENU_FOOT - bh) / 2)
      local b_plus  = { x = x + w - 12 - 44, y = by, w = 44, h = bh }
      local b_val   = { x = b_plus.x - 54 - 4, y = by, w = 54, h = bh }
      local b_minus = { x = b_val.x - 44 - 4, y = by, w = 44, h = bh }
      return { y = row_y, minus = b_minus, val = b_val, plus = b_plus }
    end
    local fy = y + MENU_HEAD + rows * MENU_ROW + 6
    sub_controls = {
      y = fy,
      size = stepper_row(fy),
      pos = stepper_row(fy + MENU_FOOT),
      delay = stepper_row(fy + MENU_FOOT * 2)
    }
  end

  return {
    x = x, y = y, w = w, h = h,
    rowH = MENU_ROW, head = MENU_HEAD,
    items = items, rows = rows, current = current,
    title = title, count_label = count_label,
    cursor = cursor, scroll = S.menu_scroll, max_scroll = max_scroll,
    sub_controls = sub_controls
  }
end

local function hit(r, x, y, extra)
  local e = extra or 2
  return r and x >= r.x - e and x <= r.x + r.w + e and y >= r.y - e and y <= r.y + r.h + e
end

local function menu_head_hit(M, x, y)
  if not M then return false end
  return x >= M.x - 2 and x <= M.x + M.w + 2
    and y >= M.y - 3 and y <= M.y + M.head + 2
end

local function menu_apply_scroll(rows, count, max_scroll, scroll)
  S.menu_scroll = clamp(math.floor(scroll + 0.5), 0, max_scroll)
  local top = S.menu_scroll + 1
  local bottom = math.min(count, S.menu_scroll + rows)
  S.menu_cursor = clamp(S.menu_cursor or 1, top, bottom)
end

local function seek_frac_at(L, x)
  return clamp((x - L.seek.x) / L.seek.w, 0, 1)
end

-- ---------------------------------------------------------------------------
-- Drawing
-- ---------------------------------------------------------------------------

local function emit_osd(w, h, str)
  if str == last_ass and w == last_w and h == last_h then
    return
  end
  last_ass = str
  last_w = w
  last_h = h
  mp.set_osd_ass(w, h, str)
end

-- Initial loading screen mirroring Kino's editorial cinema handoff.
local function draw_loading(L)
  local cx, cy = L.w / 2, L.h / 2
  local lines = {}
  lines[#lines + 1] = box(0, 0, L.w, L.h, 0, PANEL, 0)

  -- Subtle hairline cinema frame marks.
  local fw = math.min(480, L.w - 64)
  local fx = cx - fw / 2
  lines[#lines + 1] = box(fx, cy - 92, fw, 1, 0, BORDER, op(0.85))
  lines[#lines + 1] = box(fx, cy + 92, fw, 1, 0, BORDER, op(0.85))

  -- Spinning accent ring.
  local scx, scy = cx, cy - 52
  lines[#lines + 1] = ring_circle(scx, scy, 15, PANEL, 255, WHITE, op(0.12), 2.2)
  local ang = (S.spin or 0) - math.pi / 2
  lines[#lines + 1] = arc_ribbon(scx, scy, 15, 2.4, ang, ang + 1.8, ACCENT, 0, false)

  local sub_top = clean_text(P.subtitle)
  local eyebrow = sub_top ~= ""
    and ("STARTING PLAYBACK  ·  " .. string.upper(sub_top))
    or "STARTING PLAYBACK"
  lines[#lines + 1] = text_an(
    5, cx, cy - 14, 10, ACCENT, op(0.92),
    fit_text(eyebrow, fw, 10, true, true), true, true, 1.8
  )

  local title_size = L.w < 640 and 24 or 32
  local title = fit_text(real_title(), L.w - 96, title_size, true, false)
  lines[#lines + 1] = text_an(5, cx, cy + 20, title_size, WHITE, 0, title, true, false)

  -- Sleek indeterminate scan bar.
  local bar_w = math.min(200, fw - 40)
  local bar_x = cx - bar_w / 2
  local bar_y = cy + 54
  lines[#lines + 1] = box(bar_x, bar_y, bar_w, 2.5, 1.25, WHITE, op(0.10))
  local phase = ((S.spin or 0) * 0.25) % 2.0
  local t = phase <= 1.0 and phase or (2.0 - phase)
  local seg_w = bar_w * 0.32
  lines[#lines + 1] = box(bar_x + (bar_w - seg_w) * t, bar_y, seg_w, 2.5, 1.25, ACCENT, 0)

  -- ESC keycap hint.
  local hint_y = cy + 74
  lines[#lines + 1] = text_an(5, cx, hint_y, 11, MUTED, op(0.82), "Press ESC to cancel", false, true, 0.5)

  emit_osd(L.w, L.h, table.concat(lines, "\n"))
end

local function draw()
  local L = layout()
  if not P.lua_enabled then
    emit_osd(L.w, L.h, "")
    return
  end
  if not S.ready then
    draw_loading(L)
    return
  end

  local pos = (S.drag == "seek" and S.scrub_frac and P.dur > 0)
    and (P.dur * S.scrub_frac) or P.pos
  local dur = P.dur
  local paused = P.paused
  local buffering = P.buffering or P.loading_next
  local action = not P.loading_next and overlay_action() or nil
  local action_r = overlay_rect(L, action)
  local hud_a = S.hud_alpha
  local show_hud = hud_a > 0.01

  if not show_hud and not S.toast and not buffering and not action then
    emit_osd(L.w, L.h, "")
    return
  end

  local lines = {}
  local function fa(v) return op(v * hud_a) end
  local function btn_bg(r, radius, hovered, active)
    if active then
      return stroked_box(r.x, r.y, r.w, r.h, radius, ACCENT, fa(0.16), ACCENT, fa(0.45), 1)
    elseif hovered then
      return stroked_box(r.x, r.y, r.w, r.h, radius, WHITE, fa(0.11), WHITE, fa(0.14), 1)
    end
    return nil
  end

  if show_hud then
    -- Subtle paused cinema vignette.
    if paused then
      lines[#lines + 1] = box(0, 0, L.w, L.h, 0, BLACK, fa(0.28))
    end

    -- Top bar: Back button, editorial title block, live badges, Mini, Info.
    local back_bg = btn_bg(L.back, R_MD, S.hover_id == "back", false)
    if back_bg then
      lines[#lines + 1] = back_bg
    else
      lines[#lines + 1] = stroked_box(
        L.back.x, L.back.y, L.back.w, L.back.h, R_MD,
        PANEL, fa(0.48), BORDER, fa(0.65), 1
      )
    end
    lines[#lines + 1] = icon_back(L.back.x + L.back.w / 2, L.back.y + L.back.h / 2, WHITE, fa(0.95))

    local title = fit_text(real_title(), L.titleMax, L.titleSize, true, false)
    local sub_str = clean_text(P.subtitle)
    local bcy = L.back.y + L.back.h / 2
    if sub_str ~= "" then
      local eyebrow = fit_text(string.upper(sub_str), L.titleMax, L.eyebrowSize, true, true)
      local block_h = L.eyebrowSize + 4 + L.titleSize
      local ty = math.floor(bcy - block_h / 2)
      lines[#lines + 1] = text(L.titleX, ty, L.eyebrowSize, ACCENT, fa(0.88), eyebrow, true, true, 1.2)
      lines[#lines + 1] = text(L.titleX, ty + L.eyebrowSize + 4, L.titleSize, WHITE, fa(0.98), title, true, false)
    else
      lines[#lines + 1] = text_an(4, L.titleX, bcy + 0.5, L.titleSize, WHITE, fa(0.98), title, true, false)
    end

    -- Top-right capability badges (4K HDR, DIRECT, HW).
    for _, b in ipairs(L.badges) do
      local border_c = b.accent and ACCENT or BORDER
      local border_o = b.accent and 0.55 or 0.75
      local txt_c = b.accent and ACCENT_HI or DIM
      lines[#lines + 1] = stroked_box(b.x, b.y, b.w, b.h, R_SM, PANEL, fa(0.72), border_c, fa(border_o), 1)
      lines[#lines + 1] = text_an(5, b.x + b.w / 2, b.y + b.h / 2 + 0.5, 10, txt_c, fa(0.95), b.text, true, true, 0.8)
    end

    -- Mini-player & Info buttons.
    local mbg = btn_bg(L.miniBtn, R_MD, S.hover_id == "mini", P.mini)
    if mbg then
      lines[#lines + 1] = mbg
    else
      lines[#lines + 1] = stroked_box(L.miniBtn.x, L.miniBtn.y, L.miniBtn.w, L.miniBtn.h, R_MD, PANEL, fa(0.48), BORDER, fa(0.65), 1)
    end
    lines[#lines + 1] = icon_mini(L.miniBtn.x + L.miniBtn.w / 2, L.miniBtn.y + L.miniBtn.h / 2, WHITE, P.mini, fa(0.95))

    local ibg = btn_bg(L.info, R_MD, S.hover_id == "info", S.info)
    if ibg then
      lines[#lines + 1] = ibg
    else
      lines[#lines + 1] = stroked_box(L.info.x, L.info.y, L.info.w, L.info.h, R_MD, PANEL, fa(0.48), BORDER, fa(0.65), 1)
    end
    lines[#lines + 1] = icon_info(L.info.x + L.info.w / 2, L.info.y + L.info.h / 2, S.info and ACCENT_HI or WHITE, fa(0.95))

    -- Floating bottom cinema dock container.
    local D = L.dock
    lines[#lines + 1] = stroked_box(D.x, D.y, D.w, D.h, D.r, PANEL, fa(0.84), BORDER, fa(0.90), 1)
    -- Subtle top inner highlight line inside dock.
    lines[#lines + 1] = box(D.x + D.r, D.y + 1, D.w - D.r * 2, 1, 0, WHITE, fa(0.06))

    -- Timeline bar inside dock.
    local frac = dur > 0 and clamp(pos / dur, 0, 1) or 0
    local seek_active = S.hover_seek or S.drag == "seek"
    local thick = seek_active and 6 or 4
    local bar_x = L.seek.x
    local bar_w = L.seek.w
    local bar_y = L.seekY - thick / 2
    local radius = thick / 2

    -- Track base.
    lines[#lines + 1] = box(bar_x, bar_y, bar_w, thick, radius, WHITE, fa(0.16))

    -- Cached / buffered range.
    if dur > 0 and P.cache_dur > 0 then
      local cfrac = clamp((P.pos + P.cache_dur) / dur, 0, 1)
      if cfrac > frac then
        lines[#lines + 1] = box(bar_x, bar_y, math.max(thick, bar_w * cfrac), thick, radius, WHITE, fa(0.22))
      end
    end

    -- Visual Media Segment highlights (Intro / Recap / Credits) on timeline.
    if dur > 0 and #P.segments > 0 then
      for _, seg in ipairs(P.segments) do
        local sf = clamp(seg.start / dur, 0, 1)
        local ef = clamp(seg["end"] / dur, 0, 1)
        local sw = (ef - sf) * bar_w
        if sw >= 2 then
          local is_skip = (seg.kind == "intro" or seg.kind == "opening" or seg.kind == "recap")
          lines[#lines + 1] = box(
            bar_x + sf * bar_w, bar_y, sw, thick, 1,
            is_skip and ACCENT_HI or DIM, fa(is_skip and 0.40 or 0.25)
          )
        end
      end
    end

    -- Progress fill.
    local filled = bar_w * frac
    if filled > 0 then
      lines[#lines + 1] = box(
        bar_x, bar_y, math.min(bar_w, math.max(thick, filled)), thick, radius,
        seek_active and ACCENT_HI or ACCENT, fa(1.0)
      )
    end

    -- Playhead scrubber knob (subtle at rest, expanded with accent halo when active).
    local kx = bar_x + filled
    if seek_active then
      lines[#lines + 1] = disc(kx, L.seekY, 10.5, ACCENT, fa(0.22))
      lines[#lines + 1] = ring_circle(kx, L.seekY, 6.2, WHITE, fa(1.0), ACCENT, fa(0.9), 1.4)
    else
      lines[#lines + 1] = ring_circle(kx, L.seekY, 4.6, WHITE, fa(0.95), PANEL, fa(0.8), 1.0)
    end

    -- Rich Hover / Drag Scrub Preview Card.
    if seek_active and dur > 0 then
      local hx = clamp(S.mx, bar_x, bar_x + bar_w)
      local target_t = dur * seek_frac_at(L, hx)
      local label = fmt(target_t)
      local delta_t = target_t - P.pos
      local delta_str = math.abs(delta_t) >= 2 and fmt_signed(delta_t) or ""
      local seg_title = segment_at_time(target_t)
      local ch_text = seg_title and fit_text(seg_title, 220, 11, false, false) or ""

      local ts = 12
      local line1_w = text_width(label, ts, true, true)
        + (delta_str ~= "" and (10 + text_width(delta_str, 10, true, true)) or 0)
      local ch_w = ch_text ~= "" and text_width(ch_text, 11, false, false) or 0
      local tw = clamp(math.floor(math.max(line1_w, ch_w) + 24 + 0.5), 76, 280)
      local th = ch_text ~= "" and 44 or 28
      local tx = clamp(hx - tw / 2, D.x, D.x + D.w - tw)
      local ty = D.y - 10 - th

      -- Hover cursor hairline on track.
      if S.drag ~= "seek" then
        lines[#lines + 1] = box(hx - 0.75, bar_y - 5, 1.5, thick + 10, 0.75, WHITE, fa(0.45))
      end

      lines[#lines + 1] = stroked_box(tx, ty, tw, th, R_MD, ELEVATED, fa(0.97), BORDER, fa(0.95), 1)
      if ch_text ~= "" then
        lines[#lines + 1] = text(tx + 12, ty + 8, ts, WHITE, fa(1.0), label, true, true)
        if delta_str ~= "" then
          lines[#lines + 1] = text_an(6, tx + tw - 12, ty + 14, 10, ACCENT_HI, fa(0.92), delta_str, true, true)
        end
        lines[#lines + 1] = text(tx + 12, ty + 24, 11, DIM, fa(0.92), fit_text(ch_text, tw - 24, 11, false, false), false, false)
      else
        if delta_str ~= "" then
          lines[#lines + 1] = text_an(4, tx + 12, ty + th / 2 + 0.5, ts, WHITE, fa(1.0), label, true, true)
          lines[#lines + 1] = text_an(6, tx + tw - 12, ty + th / 2 + 0.5, 10, ACCENT_HI, fa(0.92), delta_str, true, true)
        else
          lines[#lines + 1] = text_an(5, tx + tw / 2, ty + th / 2 + 0.5, ts, WHITE, fa(1.0), label, true, true)
        end
      end
    end

    -- Bottom row — Left transport cluster.
    local play_hover = S.hover_id == "play"
    if play_hover then
      lines[#lines + 1] = stroked_box(L.play.x, L.play.y, L.play.w, L.play.h, R_MD, ACCENT, fa(0.20), ACCENT, fa(0.55), 1)
    else
      lines[#lines + 1] = stroked_box(L.play.x, L.play.y, L.play.w, L.play.h, R_MD, WHITE, fa(0.08), BORDER, fa(0.65), 1)
    end
    local pcx, pcy = L.play.x + L.play.w / 2, L.play.y + L.play.h / 2
    if paused then
      lines[#lines + 1] = icon_play(pcx + 0.8, pcy, play_hover and ACCENT_HI or WHITE, fa(1.0))
    else
      lines[#lines + 1] = icon_pause(pcx, pcy, play_hover and ACCENT_HI or WHITE, fa(1.0))
    end

    if L.rew then
      local bg = btn_bg(L.rew, R_MD, S.hover_id == "rew", false)
      if bg then lines[#lines + 1] = bg end
      lines[#lines + 1] = icon_skip10(L.rew.x + L.rew.w / 2, L.rowY, false, WHITE, fa(0.9))
    end
    if L.fwd then
      local bg = btn_bg(L.fwd, R_MD, S.hover_id == "fwd", false)
      if bg then lines[#lines + 1] = bg end
      lines[#lines + 1] = icon_skip10(L.fwd.x + L.fwd.w / 2, L.rowY, true, WHITE, fa(0.9))
    end
    if L.next then
      local bg = btn_bg(L.next, R_MD, S.hover_id == "next", false)
      if bg then lines[#lines + 1] = bg end
      lines[#lines + 1] = icon_next(L.next.x + L.next.w / 2, L.rowY, WHITE, fa(0.9))
    end

    if L.div1X then
      lines[#lines + 1] = box(L.div1X, L.rowY - 9, 1, 18, 0, WHITE, fa(0.12))
    end

    -- Volume.
    local vfrac = clamp((P.muted and 0 or P.volume) / 100, 0, 1)
    local vlevel = (not P.muted and P.volume >= 55) and 2 or ((not P.muted and P.volume > 0) and 1 or 0)
    local sbg = btn_bg(L.speaker, R_MD, S.hover_id == "speaker", false)
    if sbg then lines[#lines + 1] = sbg end
    lines[#lines + 1] = icon_speaker(L.speaker.x + L.speaker.w / 2, L.rowY, WHITE, vlevel, P.muted, fa(0.92))

    local vol_active = S.hover_vol or S.drag == "vol"
    local vt_h = vol_active and 5 or 3.5
    local vt_y = L.rowY - vt_h / 2
    lines[#lines + 1] = box(L.vol.x, vt_y, L.vol.w, vt_h, vt_h / 2, WHITE, fa(0.18))
    if vfrac > 0 then
      lines[#lines + 1] = box(L.vol.x, vt_y, math.max(vt_h, L.vol.w * vfrac), vt_h, vt_h / 2, vol_active and ACCENT or WHITE, fa(0.92))
    end
    local vhx = L.vol.x + L.vol.w * vfrac
    lines[#lines + 1] = disc(vhx, L.rowY, vol_active and 5.2 or 3.6, WHITE, fa(0.98))
    if vol_active then
      local vlabel = P.muted and "Muted" or (math.floor(P.volume + 0.5) .. "%")
      local vtw = math.floor(text_width(vlabel, 10, true, true) + 16 + 0.5)
      local vtx = clamp(vhx - vtw / 2, D.x, D.x + D.w - vtw)
      local vty = L.rowY - 32
      lines[#lines + 1] = stroked_box(vtx, vty, vtw, 22, R_MD, ELEVATED, fa(0.97), BORDER, fa(0.95), 1)
      lines[#lines + 1] = text_an(5, vtx + vtw / 2, vty + 11.5, 10, WHITE, fa(1.0), vlabel, true, true)
    end

    -- Timecode + wall-clock end time.
    local tbg = btn_bg(L.time, R_MD, S.hover_id == "time", false)
    if tbg then lines[#lines + 1] = tbg end
    lines[#lines + 1] = text_an(
      5, L.time.x + L.time.w / 2, L.time.y + L.time.h / 2 + 0.5,
      L.time.size, WHITE, fa(0.92), L.time.label, false, true
    )
    if L.endsClock then
      lines[#lines + 1] = text_an(4, L.endsClock.x, L.endsClock.y + 0.5, 11, MUTED, fa(0.85), L.endsClock.text, false, true)
    end

    -- Bottom row — Right utility cluster.
    if L.speed then
      local sp_mod = math.abs(P.speed - 1.0) > 0.01
      local bg = btn_bg(L.speed, R_MD, S.hover_id == "speed", S.menu == "speed" or sp_mod)
      if bg then lines[#lines + 1] = bg end
      lines[#lines + 1] = text_an(
        5, L.speed.x + L.speed.w / 2, L.speed.y + L.speed.h / 2 + 0.5,
        L.speed.size, (S.menu == "speed" or sp_mod) and ACCENT_HI or WHITE,
        fa((S.menu == "speed" or sp_mod) and 1.0 or 0.88), L.speed.label, true, true
      )
    end

    local abg = btn_bg(L.audio, R_MD, S.hover_id == "audio", S.menu == "audio")
    if abg then lines[#lines + 1] = abg end
    lines[#lines + 1] = icon_audio_tracks(
      L.audio.x + L.audio.w / 2, L.rowY,
      S.menu == "audio" and ACCENT_HI or WHITE, fa(0.92)
    )

    local sub_on = P.sid ~= nil and P.sid ~= "no" and P.sid ~= ""
    local cbg = btn_bg(L.sub, R_MD, S.hover_id == "sub", S.menu == "sub" or S.menu == "subadd")
    if cbg then lines[#lines + 1] = cbg end
    lines[#lines + 1] = icon_cc(L.sub.x + L.sub.w / 2, L.rowY, sub_on or S.menu == "sub", WHITE, fa(0.92))

    local fbg = btn_bg(L.full, R_MD, S.hover_id == "full", false)
    if fbg then lines[#lines + 1] = fbg end
    lines[#lines + 1] = icon_fullscreen(L.full.x + L.full.w / 2, L.rowY, P.fullscreen, WHITE, fa(0.92))

    -- Paused center cinema medallion.
    if paused and not S.menu then
      local bp = L.bigplay
      local bph = S.hover_id == "bigplay"
      if bph then
        lines[#lines + 1] = disc(bp.cx, bp.cy, bp.r + 5, ACCENT, fa(0.14))
      end
      lines[#lines + 1] = ring_circle(
        bp.cx, bp.cy, bp.r,
        PANEL, fa(bph and 0.88 or 0.72),
        bph and ACCENT or BORDER, fa(bph and 0.95 or 0.85), 1.6
      )
      lines[#lines + 1] = icon_play_big(bp.cx + 2, bp.cy, bph and ACCENT_HI or WHITE, fa(0.98))
    end
  end

  -- Telemetry / Playback Info panel.
  if S.info then
    local stream_rows, engine_rows = telemetry_sections()
    local R = info_rect(L, #stream_rows, #engine_rows)
    lines[#lines + 1] = stroked_box(R.x, R.y, R.w, R.h, R_LG, ELEVATED, op(0.96), BORDER, op(0.95), 1)
    lines[#lines + 1] = box(R.x + 14, R.y + R.head - 1, R.w - 28, 1, 0, BORDER, op(0.85))
    lines[#lines + 1] = text_an(4, R.x + 14, R.y + R.head / 2 + 0.5, 10, ACCENT, 0, "PLAYBACK TELEMETRY", true, true, 1.4)

    local y = R.y + R.head + 6
    local function draw_section(header, rows)
      lines[#lines + 1] = text_an(4, R.x + 14, y + R.secH / 2, 9, MUTED, 0, header, true, true, 1.3)
      y = y + R.secH
      for _, row in ipairs(rows) do
        local cy = y + R.rowH / 2
        local lbl = fit_text(row[1], 84, 11, false, true)
        local val = fit_text(row[2], R.w - 28 - 92, 12, false, false)
        lines[#lines + 1] = text_an(4, R.x + 14, cy + 0.5, 11, MUTED, 0, lbl, false, true)
        lines[#lines + 1] = text_an(6, R.x + R.w - 14, cy + 0.5, 12, WHITE, op(0.94), val, false, false)
        y = y + R.rowH
      end
    end

    draw_section("STREAM", stream_rows)
    lines[#lines + 1] = box(R.x + 14, y + 3, R.w - 28, 1, 0, BORDER, op(0.75))
    y = y + 10
    draw_section("ENGINE", engine_rows)
  end

  -- Skip Intro / Recap pill or Up Next Card.
  if action and action_r and not S.menu and not (S.hover_seek or S.drag == "seek") then
    local ar = action_r
    if action.kind == "next" then
      local cta_hover = S.hover_id == "overlay"
      local close_hover = S.hover_id == "overlay_close"
      lines[#lines + 1] = stroked_box(ar.x, ar.y, ar.w, ar.h, R_LG, ELEVATED, op(0.95), BORDER, op(0.95), 1)
      local ey = action.subtitle ~= "" and ("UP NEXT  ·  " .. string.upper(action.subtitle)) or "UP NEXT"
      lines[#lines + 1] = text(ar.x + 14, ar.y + 12, 10, ACCENT, 0, fit_text(ey, ar.w - 50, 10, true, true), true, true, 1.3)
      lines[#lines + 1] = text(ar.x + 14, ar.y + 29, 14, WHITE, 0, fit_text(action.title, ar.w - 28, 14, true, false), true, false)

      if close_hover then
        lines[#lines + 1] = box(ar.close.x, ar.close.y, ar.close.w, ar.close.h, R_SM, WHITE, op(0.12))
      end
      lines[#lines + 1] = icon_close_small(ar.close.x + ar.close.w / 2, ar.close.y + ar.close.h / 2, close_hover and WHITE or MUTED, 0)

      lines[#lines + 1] = box(ar.cta.x, ar.cta.y, ar.cta.w, ar.cta.h, R_MD, cta_hover and ACCENT_HI or ACCENT, 0)
      lines[#lines + 1] = text_an(5, ar.cta.x + ar.cta.w / 2, ar.cta.y + ar.cta.h / 2 + 0.5, 12, PANEL, 0, "Play Next  [S]", true, false)
    else
      local hovered = S.hover_id == "overlay"
      lines[#lines + 1] = stroked_box(
        ar.x, ar.y, ar.w, ar.h, R_MD,
        hovered and ACCENT_HI or ACCENT, 0,
        ACCENT_HI, op(0.6), 1
      )
      lines[#lines + 1] = icon_ff_small(ar.x + 18, ar.y + ar.h / 2, PANEL, 0)
      lines[#lines + 1] = text_an(
        4, ar.x + 30, ar.y + ar.h / 2 + 0.5, L.compact and 12 or 13,
        PANEL, 0, action.label, true, false
      )
      lines[#lines + 1] = text_an(
        6, ar.x + ar.w - 12, ar.y + ar.h / 2 + 0.5, 10,
        PANEL, op(0.65), "[S]", true, true
      )
    end
  end

  -- Popover Menu Sheet.
  if S.menu then
    local M = menu_rect(L)
    lines[#lines + 1] = stroked_box(M.x, M.y, M.w, M.h, R_LG, ELEVATED, op(0.97), BORDER, op(0.98), 1)
    lines[#lines + 1] = box(M.x + 12, M.y + M.head - 1, M.w - 24, 1, 0, BORDER, op(0.85))
    -- Drag handle pill.
    lines[#lines + 1] = box(M.x + M.w / 2 - 14, M.y + 6, 28, 2.5, 1.25, WHITE, op(0.22))
    lines[#lines + 1] = text_an(4, M.x + 14, M.y + M.head / 2 + 2.5, 10, ACCENT, 0, string.upper(M.title), true, true, 1.3)
    if M.count_label and M.count_label ~= "" then
      lines[#lines + 1] = text_an(6, M.x + M.w - 14, M.y + M.head / 2 + 2.5, 9, MUTED, 0, M.count_label, true, true, 0.9)
    end

    if #M.items == 0 then
      lines[#lines + 1] = text_an(5, M.x + M.w / 2, M.y + M.head + M.rowH / 2, 12, MUTED, 0, "No options available", false, false)
    else
      local right_pad = 12
      for vis_i = 1, M.rows do
        local item_i = vis_i + M.scroll
        local item = M.items[item_i]
        if item then
          local rowY = M.y + M.head + (vis_i - 1) * M.rowH
          local selected = tostring(item.id) == tostring(M.current)
          local hovered = (M.scroll + vis_i) == M.cursor
          if hovered and selected then
            lines[#lines + 1] = stroked_box(M.x + 6, rowY + 2, M.w - 12, M.rowH - 4, R_SM, ACCENT, op(0.18), ACCENT, op(0.35), 1)
          elseif hovered then
            lines[#lines + 1] = box(M.x + 6, rowY + 2, M.w - 12, M.rowH - 4, R_SM, WHITE, op(0.08))
          elseif selected then
            lines[#lines + 1] = box(M.x + 6, rowY + 2, M.w - 12, M.rowH - 4, R_SM, ACCENT, op(0.11))
          end
          local cy = rowY + M.rowH / 2
          if selected then
            lines[#lines + 1] = icon_check(M.x + 20, cy, ACCENT_HI, 0)
          elseif tostring(item.id) == "__add" then
            lines[#lines + 1] = text_an(5, M.x + 20, cy + 0.5, 14, ACCENT, 0, "+", true, true)
          end
          local meta = clean_text(item.meta or "")
          local metaW = meta ~= "" and text_width(meta, 10, false, true) or 0
          local labelMax = M.w - 36 - right_pad - (metaW > 0 and (metaW + 14) or 0)
          local label = fit_text(item.label or "", labelMax, 13, selected, false)
          local color = (selected or hovered) and WHITE or DIM
          lines[#lines + 1] = text_an(4, M.x + 36, cy + 0.5, 13, color, 0, label, selected, false)
          if meta ~= "" then
            lines[#lines + 1] = text_an(
              6, M.x + M.w - right_pad, cy + 0.5, 10,
              selected and ACCENT_HI or MUTED, 0,
              fit_text(meta, 110, 10, false, true), false, true
            )
          end
        end
      end
    end

    -- Inline Subtitle Size & Sync Delay controls in the Subtitles menu.
    if M.sub_controls then
      local sc = M.sub_controls
      lines[#lines + 1] = box(M.x + 12, sc.y, M.w - 24, 1, 0, BORDER, op(0.85))

      local function draw_step_btn(r, id, lbl, accent_text)
        local hov = S.hover_id == id
        lines[#lines + 1] = stroked_box(
          r.x, r.y, r.w, r.h, R_SM,
          hov and WHITE or PANEL, hov and op(0.14) or op(0.70),
          hov and ACCENT or BORDER, op(0.9), 1
        )
        lines[#lines + 1] = text_an(
          5, r.x + r.w / 2, r.y + r.h / 2 + 0.5, 10,
          accent_text and ACCENT_HI or WHITE, 0, lbl, true, true
        )
      end

      -- Text Size row.
      local sz = sc.size
      local scy = sz.y + MENU_FOOT / 2
      lines[#lines + 1] = text_an(4, M.x + 14, scy + 0.5, 10, MUTED, 0, "TEXT SIZE", true, true, 1.0)
      draw_step_btn(sz.minus, "sub_size_minus", "−", false)
      local sval = P.sub_scale or 1.0
      local spct = math.floor(sval * 100 + 0.5)
      draw_step_btn(sz.val, "sub_size_reset", tostring(spct) .. "%", math.abs(sval - 1.0) >= 0.02)
      draw_step_btn(sz.plus, "sub_size_plus", "+", false)

      -- Position row.
      local sp = sc.pos
      local pcy = sp.y + MENU_FOOT / 2
      lines[#lines + 1] = text_an(4, M.x + 14, pcy + 0.5, 10, MUTED, 0, "POSITION", true, true, 1.0)
      draw_step_btn(sp.minus, "sub_pos_up", "↑", false)
      local pval = math.floor((P.sub_pos or 100) + 0.5)
      draw_step_btn(sp.val, "sub_pos_reset", tostring(pval) .. "%", math.abs(pval - 100) >= 1)
      draw_step_btn(sp.plus, "sub_pos_down", "↓", false)

      -- Sync Delay row.
      local dl = sc.delay
      local dcy = dl.y + MENU_FOOT / 2
      lines[#lines + 1] = text_an(4, M.x + 14, dcy + 0.5, 10, MUTED, 0, "SYNC DELAY", true, true, 1.0)
      draw_step_btn(dl.minus, "sub_delay_minus", "-0.1s", false)
      local dval = P.sub_delay or 0
      local dtxt = math.abs(dval) < 0.05 and "0.0s" or string.format("%+.1fs", dval)
      draw_step_btn(dl.val, "sub_delay_reset", dtxt, math.abs(dval) >= 0.05)
      draw_step_btn(dl.plus, "sub_delay_plus", "+0.1s", false)
    end
  end

  -- Buffering / Loading Next Episode pill.
  if buffering then
    local label = P.loading_next and "Loading next episode…" or "Buffering…"
    local tw = text_width(label, 13, false, false)
    local bw = math.floor(56 + tw + 0.5)
    local bh = 40
    local bx = (L.w - bw) / 2
    local by = (L.h - bh) / 2
    lines[#lines + 1] = stroked_box(bx, by, bw, bh, R_LG, ELEVATED, op(0.95), BORDER, op(0.95), 1)
    local scx, scy = bx + 22, by + bh / 2
    lines[#lines + 1] = ring_circle(scx, scy, 7, PANEL, 255, WHITE, op(0.14), 1.8)
    local ang = S.spin or 0
    lines[#lines + 1] = arc_ribbon(scx, scy, 7, 1.9, ang, ang + 3.8, ACCENT, 0, false)
    lines[#lines + 1] = text_an(4, bx + 39, by + bh / 2 + 0.5, 13, WHITE, op(0.96), label, false, false)
  end

  -- Toast pill.
  if S.toast then
    local label = fit_text(clean_text(S.toast), L.w - 64, 12, true, false)
    local tw = text_width(label, 12, true, false)
    local th = 34
    local tw_pill = math.floor(34 + tw + 0.5)
    local tx = (L.w - tw_pill) / 2
    local ty
    if S.menu then
      local M = menu_rect(L)
      ty = M.y - th - 10
    elseif show_hud then
      ty = L.dock.y - th - 12
    else
      ty = L.h - th - 28
    end
    ty = clamp(ty, L.topY + L.btn + 8, L.h - th - 12)
    lines[#lines + 1] = stroked_box(tx, ty, tw_pill, th, R_LG, ELEVATED, op(0.96), BORDER, op(0.95), 1)
    lines[#lines + 1] = text_an(5, tx + tw_pill / 2, ty + th / 2 + 0.5, 12, WHITE, op(0.96), label, true, false)
  end

  emit_osd(L.w, L.h, table.concat(lines, "\n"))
end

-- ---------------------------------------------------------------------------
-- Coalesced Render & Fade Scheduler
-- ---------------------------------------------------------------------------

local function flush_draw()
  if render_timer then
    render_timer:kill()
    render_timer = nil
  end
  dirty = false
  last_draw_time = mp.get_time()
  draw()
end

local function schedule_draw(immediate)
  if not P.lua_enabled then return end
  dirty = true
  if immediate then
    flush_draw()
    return
  end
  local now = mp.get_time()
  local elapsed = now - last_draw_time
  local min_interval = 0.08 -- 12.5 Hz cap for passive time-pos / cache ticks
  if elapsed >= min_interval then
    flush_draw()
  elseif not render_timer then
    render_timer = mp.add_timeout(min_interval - elapsed, function()
      render_timer = nil
      if dirty then flush_draw() end
    end)
  end
end

local function stop_fade()
  if fade_timer then
    fade_timer:kill()
    fade_timer = nil
  end
end

local function animate_hud(want_visible)
  S.visible = want_visible
  mp.set_property(HUD_VISIBLE_KEY, want_visible and "1" or "0")
  local target = want_visible and 1.0 or 0.0
  if P.reduce_motion or math.abs(S.hud_alpha - target) < 0.01 then
    stop_fade()
    S.hud_alpha = target
    schedule_draw(true)
    return
  end
  stop_fade()
  local start_a = S.hud_alpha
  local t0 = mp.get_time()
  local dur = want_visible and 0.14 or 0.20
  fade_timer = mp.add_periodic_timer(0.016, function()
    local elapsed = mp.get_time() - t0
    local u = clamp(elapsed / dur, 0, 1)
    -- Cubic ease-out
    local eased = 1 - (1 - u) ^ 3
    S.hud_alpha = start_a + (target - start_a) * eased
    if u >= 1 then
      S.hud_alpha = target
      stop_fade()
    end
    schedule_draw(true)
  end)
end

-- ---------------------------------------------------------------------------
-- State Changes & Actions
-- ---------------------------------------------------------------------------

local hide_gen = 0
local toast_gen = 0
local spin_timer = nil

local function stop_spin()
  if spin_timer then
    spin_timer:kill()
    spin_timer = nil
  end
end

local function ensure_spin()
  if spin_timer then return end
  spin_timer = mp.add_periodic_timer(0.06, function()
    local loading = (not S.ready) or P.loading_next
    local buffering = P.buffering
    if not loading and not buffering then
      stop_spin()
      return
    end
    S.spin = (S.spin or 0) + 0.28
    schedule_draw(true)
  end)
end

local function schedule_hide()
  hide_gen = hide_gen + 1
  local gen = hide_gen
  mp.add_timeout(HIDE_AFTER, function()
    if gen ~= hide_gen then return end
    if S.menu or S.drag or S.info or P.paused then
      schedule_hide()
      return
    end
    if S.hover_id or S.hover_seek or S.hover_vol then
      schedule_hide()
      return
    end
    if S.visible then
      animate_hud(false)
    end
  end)
end

local function show_controls()
  if not S.visible or S.hud_alpha < 0.99 then
    animate_hud(true)
  else
    schedule_draw(true)
  end
  schedule_hide()
end

local function show_toast(message)
  S.toast = message
  toast_gen = toast_gen + 1
  local gen = toast_gen
  schedule_draw(true)
  mp.add_timeout(TOAST_SECONDS, function()
    if gen ~= toast_gen then return end
    S.toast = nil
    schedule_draw(true)
  end)
end

local function toggle_pause()
  mp.set_property_native("pause", not P.paused)
  show_controls()
end

local function seek_absolute(target, exact)
  if target and target >= 0 then
    mp.commandv("seek", string.format("%.3f", target), exact and "absolute+exact" or "absolute")
  end
end

local function seek_drag_frac(frac)
  S.scrub_frac = clamp(frac, 0, 1)
  local now = mp.get_time()
  if P.dur > 0 and (now - last_drag_seek_time) >= 0.075 then
    last_drag_seek_time = now
    mp.commandv("seek", string.format("%.3f", P.dur * S.scrub_frac), "absolute+keyframes")
  end
end

local function seek_relative(delta)
  mp.commandv("seek", string.format("%.3f", delta), "relative")
  show_toast(delta > 0 and ("Forward " .. tostring(math.floor(delta)) .. "s") or ("Back " .. tostring(math.floor(-delta)) .. "s"))
  show_controls()
end

local function set_volume(vol)
  vol = clamp(vol, 0, 100)
  mp.set_property_number("volume", vol)
  if vol > 0 and P.muted then
    mp.set_property_native("mute", false)
  end
end

local function set_vol_frac(L, x)
  set_volume(clamp((x - L.vol.x) / L.vol.w, 0, 1) * 100)
end

local function adjust_volume(delta)
  local target = clamp((P.volume or 100) + delta, 0, 100)
  set_volume(target)
  show_toast(string.format("Volume %d%%", math.floor(target + 0.5)))
end

local function toggle_mute()
  mp.set_property_native("mute", not P.muted)
  show_toast(P.muted and "Sound on" or "Muted")
end

local function set_speed(value)
  mp.set_property_number("speed", value)
  show_toast("Speed " .. speed_label(value))
end

local function cycle_speed(dir)
  local idx, best = 1, 1e9
  for i, sp in ipairs(SPEEDS) do
    local d = math.abs(sp - (P.speed or 1.0))
    if d < best then best, idx = d, i end
  end
  set_speed(SPEEDS[((idx - 1 + dir) % #SPEEDS) + 1])
end

local function toggle_fullscreen()
  local next_fs = not P.fullscreen
  mp.set_property(FULLSCREEN_KEY, next_fs and "1" or "0")
  show_toast(next_fs and "Fullscreen" or "Windowed")
end

local function toggle_mini()
  local next_mini = not P.mini
  mp.set_property(MINI_KEY, next_mini and "1" or "0")
  show_toast(next_mini and "Mini player" or "Windowed")
  show_controls()
end

local function request_next()
  if P.has_next then
    mp.set_property(NEXT_REQ_KEY, "1")
    show_controls()
  end
end

local function adjust_sub_delay(delta)
  if delta == 0 then
    mp.set_property("sub-delay", "0")
    show_toast("Subtitle delay reset")
  else
    mp.commandv("add", "sub-delay", string.format("%.1f", delta))
    local next_d = (P.sub_delay or 0) + delta
    show_toast(string.format("Subtitle delay %+.1fs", next_d))
  end
end

local function adjust_sub_scale(delta)
  local target
  if delta == 0 then
    target = 1.0
  else
    target = clamp(math.floor(((P.sub_scale or 1.0) + delta) * 10 + 0.5) / 10, 0.5, 2.0)
  end
  mp.set_property_number("sub-scale", target)
  local pct = math.floor(target * 100 + 0.5)
  show_toast(delta == 0 and "Subtitle size reset (100%)" or ("Subtitle size " .. tostring(pct) .. "%"))
end

local function adjust_sub_pos(delta)
  local target
  if delta == 0 then
    target = 100
  else
    target = clamp(math.floor((P.sub_pos or 100) + delta + 0.5), 0, 100)
  end
  mp.set_property_number("sub-pos", target)
  show_toast(delta == 0 and "Subtitle position reset (100%)" or ("Subtitle position " .. tostring(target) .. "%"))
end

local sub_search_seq = 0
local function request_subtitle_search()
  sub_search_seq = sub_search_seq + 1
  S.sub_token = tostring(os.time()) .. "-" .. tostring(sub_search_seq)
  S.sub_loading = true
  S.sub_data = nil
  S.menu = "subadd"
  S.menu_cursor = 1
  S.menu_scroll = 0
  S.menu_hover_row = nil
  S.menu_move = nil
  mp.set_property(SUB_RESULTS_KEY, "")
  mp.set_property(SUB_SEARCH_KEY, S.sub_token)
  show_controls()
end

local function menu_active_index(name)
  local prev = S.menu
  S.menu = name
  local items, current = menu_items()
  local idx = 1
  for i, item in ipairs(items) do
    if tostring(item.id) == tostring(current) then
      idx = i
      break
    end
  end
  S.menu = prev
  return idx
end

local function toggle_menu(name)
  if S.menu == name then
    S.menu = nil
    S.menu_pos = nil
  else
    S.menu_cursor = menu_active_index(name) or 1
    S.menu_scroll = 0
    S.menu_hover_row = nil
    S.menu_pos = nil
    S.menu = name
  end
  S.menu_move = nil
  show_controls()
end

local function close_menu()
  if not S.menu then return end
  S.menu = nil
  S.menu_cursor = 1
  S.menu_scroll = 0
  S.menu_hover_row = nil
  S.menu_list_drag = nil
  S.menu_pos = nil
  S.menu_move = nil
  show_controls()
end

local function menu_move(dir)
  if not S.menu then return end
  local items = menu_items()
  if #items == 0 then return end
  S.menu_cursor = clamp((S.menu_cursor or 1) + dir, 1, #items)
  schedule_draw(true)
end

local function menu_scroll_by(delta)
  if not S.menu then return end
  local M = menu_rect()
  if M.max_scroll <= 0 then
    menu_move(delta > 0 and 1 or -1)
    return
  end
  menu_apply_scroll(M.rows, #M.items, M.max_scroll, M.scroll + delta)
  S.menu_hover_row = nil
  schedule_draw(true)
end

local function menu_activate()
  if not S.menu then return end
  local items = menu_items()
  local item = items[S.menu_cursor or 1]
  if not item then return end
  if S.menu == "sub" then
    if tostring(item.id) == "__add" then
      request_subtitle_search()
      return
    end
    mp.set_property("sid", tostring(item.id))
    show_toast(tostring(item.id) == "no" and "Subtitles off" or ("Subtitles: " .. item_full_label(item)))
  elseif S.menu == "subadd" then
    if item.id == "__loading" or item.id == "__empty" then return end
    if item.url and item.url ~= "" then
      local ok, added = pcall(mp.commandv, "sub-add", item.url, "select", item.title or item.label or "", item.lang or "")
      if not ok or not added then
        pcall(mp.commandv, "sub-add", item.url, "select")
      end
      close_menu()
      show_toast("Subtitles: " .. (item.label or "Added"))
      return
    end
  elseif S.menu == "audio" then
    mp.set_property("aid", tostring(item.id))
    show_toast("Audio: " .. item_full_label(item))
  elseif S.menu == "speed" then
    set_speed(item.id)
  end
  close_menu()
end

local function cycle_subtitles()
  local list = P.tracks_sub
  if #list == 0 then show_toast("No subtitles available"); return end
  local idx = 0
  for i, track in ipairs(list) do
    if tostring(track.id) == tostring(P.sid) then idx = i end
  end
  local next_idx = (idx + 1) % (#list + 1)
  if next_idx == 0 then
    mp.set_property("sid", "no")
    show_toast("Subtitles off")
  else
    local track = list[next_idx]
    mp.set_property("sid", tostring(track.id))
    show_toast("Subtitles: " .. format_track_label(track))
  end
end

local function cycle_audio()
  local list = P.tracks_audio
  if #list < 2 then show_toast("Only one audio track"); return end
  local idx = 0
  for i, track in ipairs(list) do
    if tostring(track.id) == tostring(P.aid) then idx = i end
  end
  local next_track = list[(idx % #list) + 1]
  mp.set_property("aid", tostring(next_track.id))
  show_toast("Audio: " .. format_track_label(next_track))
end

local function trigger_overlay_action()
  local action = overlay_action()
  if not action then return false end
  if action.kind == "next" then
    request_next()
  else
    seek_absolute(action.target, true)
    show_toast(action.label)
    show_controls()
  end
  return true
end

-- ---------------------------------------------------------------------------
-- Mouse Handling
-- ---------------------------------------------------------------------------

local start_drag_timer, stop_drag_timer

local function hover_at(x, y)
  local L = layout()
  S.hover_id = nil
  S.hover_seek = false
  S.hover_vol = false

  if S.menu then
    local M = menu_rect(L)
    if M.sub_controls then
      local sc = M.sub_controls
      if hit(sc.size.minus, x, y, 1) then S.hover_id = "sub_size_minus"; return end
      if hit(sc.size.val, x, y, 1) then S.hover_id = "sub_size_reset"; return end
      if hit(sc.size.plus, x, y, 1) then S.hover_id = "sub_size_plus"; return end
      if hit(sc.pos.minus, x, y, 1) then S.hover_id = "sub_pos_up"; return end
      if hit(sc.pos.val, x, y, 1) then S.hover_id = "sub_pos_reset"; return end
      if hit(sc.pos.plus, x, y, 1) then S.hover_id = "sub_pos_down"; return end
      if hit(sc.delay.minus, x, y, 1) then S.hover_id = "sub_delay_minus"; return end
      if hit(sc.delay.val, x, y, 1) then S.hover_id = "sub_delay_reset"; return end
      if hit(sc.delay.plus, x, y, 1) then S.hover_id = "sub_delay_plus"; return end
    end
    if hit(M, x, y, 0) then
      local row = math.floor((y - (M.y + M.head)) / M.rowH) + 1
      if row >= 1 and row <= M.rows then
        if row ~= S.menu_hover_row then
          S.menu_hover_row = row
          S.menu_cursor = clamp(M.scroll + row, 1, #M.items)
        end
      end
      return
    end
  end

  local action = overlay_action()
  local ar = overlay_rect(L, action)
  if ar and not S.menu then
    if action.kind == "next" then
      if hit(ar.close, x, y, 3) then S.hover_id = "overlay_close"; return end
      if hit(ar.cta, x, y, 2) or hit(ar, x, y, 0) then S.hover_id = "overlay"; return end
    elseif hit(ar, x, y, 3) then
      S.hover_id = "overlay"
      return
    end
  end

  if not S.visible then return end

  if P.paused and not S.menu and hit(L.bigplay, x, y, 4) then S.hover_id = "bigplay"; return end
  if hit(L.back, x, y, 3) then S.hover_id = "back"; return end
  if hit(L.miniBtn, x, y, 3) then S.hover_id = "mini"; return end
  if hit(L.info, x, y, 3) then S.hover_id = "info"; return end

  if hit(L.play, x, y, 3) then S.hover_id = "play"; return end
  if L.rew and hit(L.rew, x, y, 2) then S.hover_id = "rew"; return end
  if L.fwd and hit(L.fwd, x, y, 2) then S.hover_id = "fwd"; return end
  if L.next and hit(L.next, x, y, 2) then S.hover_id = "next"; return end
  if hit(L.speaker, x, y, 2) then S.hover_id = "speaker"; return end
  if hit(L.time, x, y, 2) then S.hover_id = "time"; return end
  if L.speed and hit(L.speed, x, y, 2) then S.hover_id = "speed"; return end
  if hit(L.audio, x, y, 2) then S.hover_id = "audio"; return end
  if hit(L.sub, x, y, 2) then S.hover_id = "sub"; return end
  if hit(L.full, x, y, 2) then S.hover_id = "full"; return end
  if hit(L.volHit, x, y, 0) then S.hover_vol = true; return end

  local seek_zone = { x = L.seek.x - 4, y = L.seek.y - 14, w = L.seek.w + 8, h = L.seek.h + 28 }
  if hit(seek_zone, x, y, 0) then S.hover_seek = true; return end
end

local function on_mouse_move(x, y)
  if not P.lua_enabled or not S.ready then return end
  if S.drag == "seek" then
    S.mx, S.my = x, y
    seek_drag_frac(seek_frac_at(layout(), x))
    schedule_draw(true)
    return
  elseif S.drag == "vol" then
    S.mx, S.my = x, y
    set_vol_frac(layout(), x)
    schedule_draw(true)
    return
  elseif S.drag == "menu_list" then
    local d = S.menu_list_drag
    S.mx, S.my = x, y
    if d and d.max_scroll > 0 then
      local dy = y - d.start_y
      if not d.moved and math.abs(dy) >= 5 then
        d.moved = true
        S.menu_hover_row = nil
      end
      if d.moved then
        menu_apply_scroll(d.rows, d.count, d.max_scroll, d.start_scroll - (dy / (d.rowH * 0.85)))
      end
    end
    schedule_draw(true)
    return
  elseif S.drag == "menu_move" then
    local d = S.menu_move
    S.mx, S.my = x, y
    if d then
      local L = layout()
      local edge = 8
      S.menu_pos = {
        x = clamp(d.origin_x + (x - d.start_x), edge, math.max(edge, L.w - edge - d.w)),
        y = clamp(d.origin_y + (y - d.start_y), edge, math.max(edge, L.h - edge - d.h))
      }
    end
    schedule_draw(true)
    return
  end

  S.mx, S.my = x, y
  local was_visible = S.visible
  hover_at(x, y)
  if not was_visible then
    animate_hud(true)
  else
    schedule_draw(true)
  end
  if not S.menu then
    schedule_hide()
  end
end

local function on_mouse_down(x, y)
  if not P.lua_enabled then return end
  S.mx, S.my = x, y
  local L = layout()

  if S.menu then
    local M = menu_rect(L)
    if M.sub_controls then
      local sc = M.sub_controls
      if hit(sc.size.minus, x, y, 1) then adjust_sub_scale(-0.1); return end
      if hit(sc.size.val, x, y, 1) then adjust_sub_scale(0); return end
      if hit(sc.size.plus, x, y, 1) then adjust_sub_scale(0.1); return end
      if hit(sc.pos.minus, x, y, 1) then adjust_sub_pos(-5); return end
      if hit(sc.pos.val, x, y, 1) then adjust_sub_pos(0); return end
      if hit(sc.pos.plus, x, y, 1) then adjust_sub_pos(5); return end
      if hit(sc.delay.minus, x, y, 1) then adjust_sub_delay(-0.1); return end
      if hit(sc.delay.val, x, y, 1) then adjust_sub_delay(0); return end
      if hit(sc.delay.plus, x, y, 1) then adjust_sub_delay(0.1); return end
    end
    if menu_head_hit(M, x, y) then
      S.menu_move = { start_x = x, start_y = y, origin_x = M.x, origin_y = M.y, w = M.w, h = M.h }
      S.drag = "menu_move"
      S.menu_hover_row = nil
      hide_gen = hide_gen + 1
      start_drag_timer()
      schedule_draw(true)
      return
    end
    if hit(M, x, y, 0) then
      local row = math.floor((y - (M.y + M.head)) / M.rowH) + 1
      if row >= 1 and row <= M.rows then
        if M.max_scroll > 0 then
          S.menu_list_drag = {
            start_y = y,
            start_scroll = M.scroll,
            row = row,
            rowH = M.rowH,
            rows = M.rows,
            count = #M.items,
            max_scroll = M.max_scroll,
            moved = false
          }
          S.drag = "menu_list"
          hide_gen = hide_gen + 1
          start_drag_timer()
          schedule_draw(true)
        else
          S.menu_cursor = clamp(M.scroll + row, 1, #M.items)
          menu_activate()
        end
      end
      return
    end
    close_menu()
    return
  end

  local action = overlay_action()
  local ar = overlay_rect(L, action)
  if ar then
    if action.kind == "next" and hit(ar.close, x, y, 3) then
      S.dismissed_next = true
      schedule_draw(true)
      return
    end
    if hit(ar, x, y, 3) then
      trigger_overlay_action()
      return
    end
  end

  if not S.visible then
    show_controls()
    return
  end

  hover_at(x, y)

  if S.info and not hit(L.info, x, y, 3) then
    S.info = false
  end
  if S.hover_seek then
    S.drag = "seek"
    hide_gen = hide_gen + 1
    seek_drag_frac(seek_frac_at(L, x))
    start_drag_timer()
    schedule_draw(true)
    return
  end
  if S.hover_vol then
    S.drag = "vol"
    hide_gen = hide_gen + 1
    set_vol_frac(L, x)
    start_drag_timer()
    schedule_draw(true)
    return
  end

  if P.paused and hit(L.bigplay, x, y, 4) then toggle_pause(); return end
  if hit(L.play, x, y, 3) then toggle_pause(); return end
  if L.rew and hit(L.rew, x, y, 2) then seek_relative(-10); return end
  if L.fwd and hit(L.fwd, x, y, 2) then seek_relative(10); return end
  if L.next and hit(L.next, x, y, 2) then request_next(); return end
  if hit(L.speaker, x, y, 2) then toggle_mute(); show_controls(); return end
  if hit(L.back, x, y, 3) then mp.command("quit"); return end
  if hit(L.miniBtn, x, y, 3) then toggle_mini(); return end
  if hit(L.info, x, y, 3) then S.info = not S.info; show_controls(); return end
  if hit(L.time, x, y, 2) then S.show_remaining = not S.show_remaining; show_controls(); return end
  if L.speed and hit(L.speed, x, y, 2) then toggle_menu("speed"); return end
  if hit(L.audio, x, y, 2) then toggle_menu("audio"); return end
  if hit(L.sub, x, y, 2) then toggle_menu("sub"); return end
  if hit(L.full, x, y, 2) then toggle_fullscreen(); return end

  -- Clicking empty space inside the bottom dock should not accidentally pause.
  if hit(L.dock, x, y, 0) then
    show_controls()
    return
  end

  toggle_pause()
end

local function on_mouse_up()
  stop_drag_timer()
  if S.drag == "seek" and S.scrub_frac and P.dur > 0 then
    -- Commit final frame-accurate seek on drag release.
    seek_absolute(P.dur * S.scrub_frac, true)
    S.scrub_frac = nil
  elseif S.drag == "menu_list" then
    local d = S.menu_list_drag
    S.drag = nil
    S.menu_list_drag = nil
    if d and not d.moved then
      S.menu_cursor = clamp(d.start_scroll + d.row, 1, d.count)
      menu_activate()
      return
    end
    hover_at(S.mx, S.my)
    schedule_hide()
    schedule_draw(true)
    return
  end
  if S.drag then
    S.drag = nil
    S.menu_list_drag = nil
    S.menu_move = nil
    hover_at(S.mx, S.my)
    schedule_hide()
    schedule_draw(true)
  end
end

-- ---------------------------------------------------------------------------
-- Key Bindings
-- ---------------------------------------------------------------------------

local bind_counter = 0
local function bind(key, fn, opts)
  bind_counter = bind_counter + 1
  mp.add_forced_key_binding(key, "kino-" .. tostring(bind_counter), function(event)
    if not P.lua_enabled then return end
    fn(event)
  end, opts)
end

local function mouse_pos()
  local ok, x, y = pcall(mp.get_mouse_pos)
  if ok and x and y then return x, y end
  return S.mx, S.my
end

local drag_timer = nil
function stop_drag_timer()
  if drag_timer then drag_timer:kill(); drag_timer = nil end
  mp.set_property(DRAGGING_KEY, "0")
end
function start_drag_timer()
  mp.set_property(DRAGGING_KEY, "1")
  if drag_timer then return end
  drag_timer = mp.add_periodic_timer(0.016, function()
    if not S.drag then stop_drag_timer(); return end
    local x, y = mouse_pos()
    if x ~= S.mx or y ~= S.my then on_mouse_move(x, y) end
  end)
end

bind("SPACE", function() if S.menu then menu_activate() else toggle_pause() end end)
bind("ENTER", function() if S.menu then menu_activate() else toggle_pause() end end)
bind("KP_ENTER", function() if S.menu then menu_activate() else toggle_pause() end end)
bind("k", function() toggle_pause() end)
bind("h", function() mp.set_property(HUD_SWITCH_KEY, "svelte") end)
bind("H", function() mp.set_property(HUD_SWITCH_KEY, "svelte") end)

bind("LEFT", function() seek_relative(-10) end, { repeatable = true })
bind("RIGHT", function() seek_relative(10) end, { repeatable = true })
bind("j", function() seek_relative(-10) end, { repeatable = true })
bind("l", function() seek_relative(10) end, { repeatable = true })

bind(".", function()
  mp.command("frame-step")
  show_toast("Next frame")
end, { repeatable = true })

bind(",", function()
  mp.command("frame-back-step")
  show_toast("Previous frame")
end, { repeatable = true })

for digit = 0, 9 do
  bind(tostring(digit), function()
    if P.dur > 0 then
      local target = P.dur * (digit / 10)
      seek_absolute(target, true)
      show_toast(string.format("Jump to %d%% (%s)", digit * 10, fmt(target)))
      show_controls()
    end
  end)
end

bind("UP", function()
  if S.menu then menu_move(-1) else adjust_volume(5); show_controls() end
end, { repeatable = true })

bind("DOWN", function()
  if S.menu then menu_move(1) else adjust_volume(-5); show_controls() end
end, { repeatable = true })

bind("f", function() toggle_fullscreen() end)
bind("p", function() toggle_mini() end)
bind("m", function() toggle_mute(); show_controls() end)
bind("n", function() request_next() end)
bind("s", function() trigger_overlay_action() end)
bind("i", function() S.info = not S.info; show_controls() end)
bind("c", function() toggle_menu("sub") end)
bind("b", function() cycle_subtitles() end)
bind("a", function() toggle_menu("audio") end)
bind("v", function() cycle_audio() end)

bind("z", function() adjust_sub_delay(-0.1) end, { repeatable = true })
bind("x", function() adjust_sub_delay(0.1) end, { repeatable = true })
bind("Z", function() adjust_sub_delay(0) end)
bind("r", function() adjust_sub_pos(-5) end, { repeatable = true })
bind("R", function() adjust_sub_pos(5) end, { repeatable = true })

bind("[", function() cycle_speed(-1); show_controls() end, { repeatable = true })
bind("]", function() cycle_speed(1); show_controls() end, { repeatable = true })
bind("BS", function() set_speed(1.0); show_controls() end)

bind("ESC", function()
  if S.menu then
    close_menu()
  elseif S.info then
    S.info = false
    show_controls()
  elseif S.visible then
    hide_gen = hide_gen + 1
    animate_hud(false)
  else
    mp.command("quit")
  end
end)

bind("mbtn_left", function(event)
  local x, y = mouse_pos()
  local act = event and event.event or "down"
  if act == "down" then on_mouse_down(x, y)
  elseif act == "up" then on_mouse_up() end
end, { complex = true })

bind("mbtn_left_dbl", function()
  local x, y = mouse_pos()
  hover_at(x, y)
  if S.visible and not S.hover_id and not S.hover_seek and not S.hover_vol then
    toggle_fullscreen()
  elseif not S.visible then
    show_controls()
  end
end)

bind("mbtn_right", function()
  if S.menu then
    close_menu()
  elseif S.visible then
    hide_gen = hide_gen + 1
    animate_hud(false)
  else
    show_controls()
  end
end)

bind("mouse_move", function()
  local x, y = mouse_pos()
  if x ~= S.mx or y ~= S.my then on_mouse_move(x, y) end
end)

bind("wheel_up", function()
  if S.menu then menu_scroll_by(-2)
  elseif S.hover_vol or S.hover_id == "speaker" then adjust_volume(5) end
end)

bind("wheel_down", function()
  if S.menu then menu_scroll_by(2)
  elseif S.hover_vol or S.hover_id == "speaker" then adjust_volume(-5) end
end)

bind("mbtn_mid", function() toggle_pause() end)

-- ---------------------------------------------------------------------------
-- Observer-Driven Cache & Lifecycle
-- ---------------------------------------------------------------------------

local function observe(name, fn)
  mp.observe_property(name, "native", function(_, value) fn(value) end)
end

observe("osd-dimensions", function(dims)
  if dims and dims.w and dims.h and dims.w > 0 and dims.h > 0 then
    S.w, S.h = dims.w, dims.h
    schedule_draw(true)
  end
end)

observe(PALETTE_KEY, function(v)
  apply_palette_raw(clean_prop_str(v))
  schedule_draw(true)
end)

observe(TITLE_KEY, function(v) P.title = clean_prop_str(v); schedule_draw(true) end)
observe(SUBTITLE_KEY, function(v) P.subtitle = clean_prop_str(v); schedule_draw(true) end)
observe(MODE_KEY, function(v) P.mode = clean_prop_str(v); if S.ready then schedule_draw(false) end end)
observe(HAS_NEXT_KEY, function(v) P.has_next = clean_prop_str(v) == "1"; if S.ready then schedule_draw(true) end end)
observe(NEXT_TITLE_KEY, function(v) P.next_title = clean_prop_str(v); if S.ready then schedule_draw(false) end end)
observe(NEXT_SUBTITLE_KEY, function(v) P.next_subtitle = clean_prop_str(v); if S.ready then schedule_draw(false) end end)
observe(FULLSCREEN_KEY, function(v) P.fullscreen = clean_prop_str(v) == "1"; if S.ready then schedule_draw(true) end end)
observe(MINI_KEY, function(v) P.mini = clean_prop_str(v) == "1"; if S.ready then schedule_draw(true) end end)
observe(REDUCE_MOTION_KEY, function(v) P.reduce_motion = clean_prop_str(v) == "1" end)
observe(SEGMENTS_KEY, function(v) P.segments = parse_segments_raw(clean_prop_str(v)); if S.ready then schedule_draw(false) end end)

observe(LOADING_NEXT_KEY, function(v)
  P.loading_next = clean_prop_str(v) == "1"
  if P.loading_next then ensure_spin() end
  schedule_draw(true)
end)

observe("pause", function(paused)
  P.paused = paused == true
  if not S.ready then return end
  if P.paused then
    hide_gen = hide_gen + 1
    animate_hud(true)
  else
    schedule_hide()
    schedule_draw(true)
  end
end)

observe("time-pos", function(val)
  P.pos = type(val) == "number" and val or 0
  if not S.ready then return end
  if S.hud_alpha > 0.01 or S.menu or S.info or S.toast or S.drag then
    schedule_draw(false)
    return
  end
  if P.paused or P.buffering or overlay_action() ~= nil then
    schedule_draw(false)
  end
end)

observe("duration", function(val)
  P.dur = type(val) == "number" and val or 0
  if S.ready and S.hud_alpha > 0.01 then schedule_draw(false) end
end)

observe("paused-for-cache", function(buffering)
  P.buffering = buffering == true
  if not S.ready then return end
  if P.buffering then ensure_spin() elseif not P.loading_next then stop_spin() end
  schedule_draw(true)
end)

observe("mouse-pos", function(pos)
  if not S.ready or not pos or not pos.x or not pos.y then return end
  if pos.x ~= S.mx or pos.y ~= S.my then
    on_mouse_move(pos.x, pos.y)
  end
end)

-- Live X11 XQueryPointer coordinates pushed from Rust while a drag is active
-- (fixes frozen mouse-pos during Button1 grabs on XWayland / GTK embedded wid).
observe(DRAG_POS_KEY, function(v)
  if not S.ready or not S.drag then return end
  local raw = clean_prop_str(v)
  if raw == "up" then
    on_mouse_up()
    return
  end
  local xs, ys = string.match(raw, "^(-?%d+),(-?%d+)$")
  if xs and ys then
    local x, y = tonumber(xs), tonumber(ys)
    if x and y and (x ~= S.mx or y ~= S.my) then
      on_mouse_move(x, y)
    end
  end
end)

observe("track-list", function(list)
  local subs, audios = {}, {}
  if type(list) == "table" then
    for _, t in ipairs(list) do
      if not t.albumart then
        if t.type == "sub" then subs[#subs + 1] = t
        elseif t.type == "audio" then audios[#audios + 1] = t end
      end
    end
  end
  P.tracks_sub = subs
  P.tracks_audio = audios
  if S.ready and (S.menu == "sub" or S.menu == "audio" or S.info) then schedule_draw(true) end
end)

observe("sid", function(v) P.sid = v ~= nil and tostring(v) or "no"; if S.ready then schedule_draw(true) end end)
observe("aid", function(v) P.aid = v ~= nil and tostring(v) or ""; if S.ready then schedule_draw(true) end end)
observe("sub-delay", function(v) P.sub_delay = type(v) == "number" and v or 0; if S.ready and (S.menu == "sub" or S.info) then schedule_draw(true) end end)
observe("sub-scale", function(v) P.sub_scale = type(v) == "number" and v or 1.0; if S.ready and S.menu == "sub" then schedule_draw(true) end end)
observe("sub-pos", function(v) P.sub_pos = type(v) == "number" and v or 100; if S.ready and S.menu == "sub" then schedule_draw(true) end end)
observe("speed", function(v) P.speed = type(v) == "number" and v or 1.0; if S.ready then schedule_draw(true) end end)
observe("volume", function(v) P.volume = type(v) == "number" and v or 100; if S.ready and S.hud_alpha > 0.01 then schedule_draw(true) end end)
observe("mute", function(v) P.muted = v == true; if S.ready and S.hud_alpha > 0.01 then schedule_draw(true) end end)
observe("media-title", function(v) P.media_title = type(v) == "string" and v or ""; if S.ready and S.hud_alpha > 0.01 then schedule_draw(false) end end)

observe("demuxer-cache-duration", function(v)
  P.cache_dur = type(v) == "number" and v or 0
  if S.ready and (S.hud_alpha > 0.01 or S.info) then schedule_draw(false) end
end)

observe("video-params", function(v)
  P.video_params = type(v) == "table" and v or nil
  if S.ready and (S.hud_alpha > 0.01 or S.info) then schedule_draw(false) end
end)

observe("audio-params", function(v)
  P.audio_params = type(v) == "table" and v or nil
  if S.ready and S.info then schedule_draw(false) end
end)

observe("video-codec", function(v) P.video_codec = type(v) == "string" and v or "" end)
observe("audio-codec", function(v) P.audio_codec = type(v) == "string" and v or "" end)
observe("hwdec-current", function(v) P.hwdec_current = type(v) == "string" and v or ""; if S.ready and S.hud_alpha > 0.01 then schedule_draw(false) end end)
observe("container-fps", function(v) P.container_fps = type(v) == "number" and v or 0 end)
observe("estimated-vf-fps", function(v) P.fps = type(v) == "number" and v or 0; if S.info then schedule_draw(false) end end)
observe("frame-drop-count", function(v) P.dropped_frames = type(v) == "number" and v or 0; if S.info then schedule_draw(false) end end)
observe("avsync", function(v) P.avsync = type(v) == "number" and v or 0; if S.info then schedule_draw(false) end end)

-- Subtitle plugin results arrive from the app as JSON.
local function parse_subtitle_results(value)
  local data = nil
  if type(value) == "string" and value ~= "" then
    local ok, parsed = pcall(utils.parse_json, value)
    if ok and type(parsed) == "table" then data = parsed end
  elseif type(value) == "table" then
    data = value
  end
  if not data then
    local raw = jf_get(SUB_RESULTS_KEY)
    if raw ~= "" then
      local ok, parsed = pcall(utils.parse_json, raw)
      if ok and type(parsed) == "table" then data = parsed end
    end
  end
  return data
end

observe(SUB_RESULTS_KEY, function(value)
  if not S.ready then return end
  local data = parse_subtitle_results(value)
  if not data then return end
  if data.token and tostring(data.token) ~= tostring(S.sub_token or "") then return end
  S.sub_loading = false
  S.sub_data = data
  if S.menu == "subadd" then
    S.menu_cursor = 1
    S.menu_scroll = 0
    schedule_draw(true)
  end
end)

mp.register_event("file-loaded", function()
  S.ready = true
  S.menu = nil
  S.menu_cursor = 1
  S.menu_scroll = 0
  S.menu_list_drag = nil
  S.drag = nil
  S.scrub_frac = nil
  S.hover_id = nil
  S.info = false
  S.hover_seek = false
  S.hover_vol = false
  S.dismissed_next = false
  S.toast = nil
  S.spin = 0
  S.sub_token = nil
  S.sub_loading = false
  S.sub_data = nil
  S.mx = -1
  S.my = -1
  P.loading_next = false
  hide_gen = hide_gen + 1
  stop_spin()
  if P.buffering then ensure_spin() end
  animate_hud(true)
  schedule_hide()
end)

mp.register_event("end-file", function()
  if not P.loading_next then
    S.ready = false
    S.visible = false
    S.hud_alpha = 0
    stop_fade()
    S.menu = nil
    S.toast = nil
    stop_spin()
    emit_osd(S.w, S.h, "")
  end
end)

observe(LUA_ENABLED_KEY, function(value)
  local enabled = value ~= "0" and value ~= "false"
  if P.lua_enabled == enabled then return end
  P.lua_enabled = enabled
  if not enabled then
    stop_fade()
    stop_spin()
    stop_drag_timer()
    S.menu = nil
    S.info = false
    S.toast = nil
    S.visible = false
    S.hud_alpha = 0
    emit_osd(S.w, S.h, "")
  else
    apply_palette_raw(jf_get(PALETTE_KEY))
    P.title = jf_get(TITLE_KEY)
    P.subtitle = jf_get(SUBTITLE_KEY)
    if (mp.get_property_number("duration", 0) or 0) > 0 then
      S.ready = true
      P.pos = mp.get_property_number("time-pos", P.pos) or P.pos
      P.dur = mp.get_property_number("duration", P.dur) or P.dur
      animate_hud(true)
      schedule_hide()
    else
      schedule_draw(true)
      ensure_spin()
    end
  end
end)

-- Initial palette sync & loading screen (or mid-playback) boot.
P.lua_enabled = jf_get(LUA_ENABLED_KEY) ~= "0"
apply_palette_raw(jf_get(PALETTE_KEY))
P.title = jf_get(TITLE_KEY)
P.subtitle = jf_get(SUBTITLE_KEY)
if P.lua_enabled then
  if (mp.get_property_number("duration", 0) or 0) > 0 then
    S.ready = true
    P.pos = mp.get_property_number("time-pos", 0) or 0
    P.dur = mp.get_property_number("duration", 0) or 0
    animate_hud(true)
    schedule_hide()
  else
    schedule_draw(true)
    ensure_spin()
  end
end
