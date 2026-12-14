from __future__ import annotations

from pathlib import Path

from models import SubtitleStyle, WordToken


def hex_to_ass_color(hex_color: str, alpha_0_1: float = 1.0) -> str:
    """Convert #RRGGBB + opacity (1=opaque, 0=transparent) -> ASS &HAABBGGRR."""
    clean = (hex_color or "#FFFFFF").strip().lstrip("#")
    if len(clean) == 3:
        clean = "".join(c * 2 for c in clean)
    if len(clean) != 6:
        clean = "FFFFFF"
    r = int(clean[0:2], 16)
    g = int(clean[2:4], 16)
    b = int(clean[4:6], 16)
    # ASS alpha: 00 = opaque, FF = transparent
    a = int(round((1.0 - max(0.0, min(1.0, alpha_0_1))) * 255))
    return f"&H{a:02X}{b:02X}{g:02X}{r:02X}"


def hex_to_ass_bgr(hex_color: str) -> str:
    """Convert #RRGGBB -> ASS inline color &HBBGGRR&."""
    clean = (hex_color or "#FFFFFF").strip().lstrip("#")
    if len(clean) == 3:
        clean = "".join(c * 2 for c in clean)
    if len(clean) != 6:
        clean = "FFFFFF"
    r = int(clean[0:2], 16)
    g = int(clean[2:4], 16)
    b = int(clean[4:6], 16)
    return f"&H{b:02X}{g:02X}{r:02X}&"


def _fmt_ass_time(sec: float) -> str:
    sec = max(0.0, sec)
    h = int(sec // 3600)
    m = int((sec % 3600) // 60)
    s = int(sec % 60)
    cs = int(round((sec - int(sec)) * 100))
    if cs >= 100:
        cs = 99
    return f"{h}:{m:02d}:{s:02d}.{cs:02d}"


def _escape_ass(text: str) -> str:
    clean = text.replace("\r\n", " ").replace("\n", " ").replace("\r", " ")
    return clean.replace("\\", r"\\").replace("{", r"\{").replace("}", r"\}")


def _sanitize_ass_font(font_family: str) -> str:
    clean = (font_family or "DejaVu Sans").replace(",", " ").replace("\r", " ").replace("\n", " ").strip()
    return clean or "DejaVu Sans"


def group_words_for_display(
    words: list[WordToken],
    clip_start: float,
    clip_end: float,
    words_per_line: int = 3,
) -> list[list[WordToken]]:
    """Group clip words into rhythmic TikTok/Reels chunks (matches frontend logic)."""
    wpl = max(1, min(8, int(words_per_line)))
    rel_words = [w for w in words if w.end > clip_start + 0.01 and w.start < clip_end - 0.01 and w.text.strip()]
    groups: list[list[WordToken]] = []
    cur: list[WordToken] = []

    for w in rel_words:
        if cur:
            pause = w.start - cur[-1].end
            prev_ended = cur[-1].text.rstrip().endswith((".", "!", "?", "…"))
            if len(cur) >= wpl or pause >= 0.50 or prev_ended:
                groups.append(cur)
                cur = []
        cur.append(w)

    if cur:
        groups.append(cur)
    return groups


def generate_ass_file(
    *,
    words: list[WordToken],
    style: SubtitleStyle,
    clip_start: float,
    clip_end: float,
    out_w: int,
    out_h: int,
    ass_path: Path,
) -> Path:
    ref_scale = min(out_w, out_h) / 1080.0
    font_size = max(16, int(round(style.font_size * ref_scale)))
    outline = round(style.outline_width * ref_scale, 2)
    shadow = round(2.0 * ref_scale, 2) if not style.box_enabled else 0.0

    primary_col = hex_to_ass_color(style.text_color, 1.0)
    outline_col = hex_to_ass_color(style.outline_color, 1.0)
    back_col = (
        hex_to_ass_color(style.box_color, style.box_opacity)
        if style.box_enabled
        else hex_to_ass_color("#000000", 0.55)
    )
    border_style = 3 if style.box_enabled else 1
    if style.box_enabled:
        outline_col = back_col
        outline = max(8.0 * ref_scale, round(10.0 * ref_scale, 2))

    bold_flag = -1 if style.bold else 0
    margin_lr = max(24, int(round(out_w * (1.0 - style.max_width) * 0.5)))

    px = int(round(out_w * max(0.05, min(0.95, style.x))))
    py = int(round(out_h * max(0.05, min(0.95, style.y))))

    base_bgr = hex_to_ass_bgr(style.text_color)
    hi_bgr = hex_to_ass_bgr(style.highlight_color)

    safe_font = _sanitize_ass_font(style.font_family)

    header = f"""[Script Info]
ScriptType: v4.00+
PlayResX: {out_w}
PlayResY: {out_h}
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: KADR,{safe_font},{font_size},{primary_col},{primary_col},{outline_col},{back_col},{bold_flag},0,0,0,100,100,0,0,{border_style},{outline},{shadow},5,{margin_lr},{margin_lr},20,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
"""

    groups = group_words_for_display(words, clip_start, clip_end, style.words_per_line)
    events: list[str] = []
    clip_dur = max(0.1, clip_end - clip_start)

    for grp in groups:
        for idx, active_word in enumerate(grp):
            ev_start = max(0.0, active_word.start - clip_start)
            if idx + 1 < len(grp):
                ev_end = max(ev_start + 0.04, grp[idx + 1].start - clip_start)
            else:
                ev_end = max(ev_start + 0.08, active_word.end - clip_start)
            ev_end = min(clip_dur, ev_end)
            if ev_end <= ev_start + 0.01:
                continue

            parts: list[str] = []
            for j, w in enumerate(grp):
                txt = w.text.upper() if style.uppercase else w.text
                esc = _escape_ass(txt)
                if j == idx:
                    parts.append(f"{{\\c{hi_bgr}\\fscx107\\fscy107}}{esc}{{\\c{base_bgr}\\fscx100\\fscy100}}")
                else:
                    parts.append(esc)

            line_text = f"{{\\an5\\pos({px},{py})}}" + " ".join(parts)
            events.append(
                f"Dialogue: 0,{_fmt_ass_time(ev_start)},{_fmt_ass_time(ev_end)},KADR,,0,0,0,,{line_text}"
            )

    ass_path.parent.mkdir(parents=True, exist_ok=True)
    ass_path.write_text(header + "\n".join(events) + "\n", encoding="utf-8")
    return ass_path
