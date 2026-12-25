"""Generate the Equity Lens demo voiceover (demo/voiceover.mp3).

Neural TTS via edge-tts (Microsoft Edge voices, en-US-GuyNeural), stitched with
ffmpeg silence between scenes. Run:  python demo/generate_voiceover.py
Requires network access to edge-tts and ffmpeg on PATH.
"""
import asyncio
import subprocess
import sys
from pathlib import Path

import edge_tts

VOICE = "en-US-GuyNeural"
RATE = "-18%"  # presenter pace (~150 wpm): clearer on camera
OUT_DIR = Path(__file__).resolve().parent
AUDIO_DIR = OUT_DIR / "audio"

# (scene id, narration) — must match docs/demo-script.md exactly.
SEGMENTS = [
    ("01-hook",
     "Most stock tools ask you to trust a black box. Equity Lens shows you the filings, "
     "the prices, and the math — live, in your browser. No AI, no servers, no login."),
    ("02-load",
     "One click loads NVIDIA. Fundamentals come from SEC filings. Prices come from Stooq — "
     "and if Stooq challenges automated clients, prices fall back to Yahoo Finance, and "
     "the banner tells you exactly which source served them."),
    ("03-fundamentals",
     "Ten metrics, each traced to a specific SEC tag, with a documented fallback chain. If "
     "a metric is missing, you see Unavailable — never a fabricated zero. And the health "
     "score grades six rules against real numbers — growth, margins, cash flow, leverage."),
    ("04-returns",
     "Returns are computed from daily candles — yearly, and a monthly seasonality heatmap. "
     "Grey cells mean no trading data for that month. Below, technicals: RSI with Wilder "
     "smoothing, moving averages, and momentum — all labelled with the exact thresholds used."),
    ("05-valuation",
     "The DCF is seeded from the latest fiscal year — free cash flow, shares, net debt — "
     "then you stress-test it. Years one to five grow, six to ten fade, and a Gordon "
     "terminal value closes the model. Change the discount rate and every scenario and "
     "sensitivity cell recalculates instantly."),
    ("06-peers",
     "Peers are curated by hand — AMD, Intel, Microsoft, Apple for NVIDIA — not guessed "
     "from an industry code. Same metrics, same rules, side by side, so the comparison is honest."),
    ("07-portfolio",
     "Finally, your own holdings — entered by hand, valued against live prices, tracked "
     "against the SPY benchmark. A holding with no price is flagged as missing, never "
     "silently dropped from the totals."),
    ("08-close",
     "Equity Lens: deterministic research, straight from SEC filings and daily prices, "
     "running entirely in your browser. For education only — not investment advice. "
     "Thanks for watching."),
]


async def synth(segment_id: str, text: str) -> Path:
    path = AUDIO_DIR / f"{segment_id}.mp3"
    for attempt in (1, 2):
        try:
            await edge_tts.Communicate(text, voice=VOICE, rate=RATE).save(path)
            return path
        except Exception as exc:  # transient network failures are common
            print(f"  {segment_id}: attempt {attempt} failed ({exc})")
    raise RuntimeError(f"failed to synthesize {segment_id}")


def run(cmd: list[str]) -> None:
    subprocess.run(cmd, check=True, capture_output=True)


def main() -> int:
    AUDIO_DIR.mkdir(parents=True, exist_ok=True)
    parts: list[Path] = []
    for segment_id, text in SEGMENTS:
        print(f"Synthesizing {segment_id} …")
        parts.append(asyncio.run(synth(segment_id, text)))

    # Silence helpers: 1.0s lead-in, 1.6s between scenes.
    lead = AUDIO_DIR / "_lead.mp3"
    pause = AUDIO_DIR / "_pause.mp3"
    run(["ffmpeg", "-y", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=stereo",
         "-t", "1.0", "-q:a", "9", str(lead)])
    run(["ffmpeg", "-y", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=stereo",
         "-t", "1.6", "-q:a", "9", str(pause)])

    concat = AUDIO_DIR / "_concat.txt"
    lines = [f"file '{lead.resolve().as_posix()}'"]
    for part in parts:
        lines.append(f"file '{part.resolve().as_posix()}'")
        lines.append(f"file '{pause.resolve().as_posix()}'")
    concat.write_text("\n".join(lines), encoding="utf-8")

    out = OUT_DIR / "voiceover.mp3"
    run(["ffmpeg", "-y", "-f", "concat", "-safe", "0", "-i", str(concat),
         "-c:a", "libmp3lame", "-q:a", "2", str(out)])
    print(f"Done: {out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
