# Pal-Bridge launch video design definition v1

**Not the look of the released film.** The film finished on 2026-12-28 is a 32-second, music-only cut in a Swiss-grid and cut-paper style; its palette and type are in [remotion/src/kit.tsx](remotion/src/kit.tsx). This page describes the earlier voiceover film.

Decided 2026-12-23. Base look: "One Line" (Gemini Neon). Borrowed: the big numeral from "One Square" (Fable). The reveal from "One Sentence" (Opus) was dropped on 2026-12-26: it showed a shared plan, and planning is Phase 2. Source storyboards and their frames are in [storyboards/](storyboards/). The rendered specimen is [design/specimen.png](design/specimen.png), built from [design/specimen.html](design/specimen.html).

"Quiet Daylight" (Gemini Helium) is not used for the video. Alan marked it as a fit for the website; that belongs to the UI session.

**Third cut (2026-12-23):** the palette, type and components below stand. The composition and motion rules are relaxed on purpose: a dark opening, a tilted plane in two shots, light and grain.

## Format

- 1920×1080, 30 fps, 60–90 seconds, rendered with Remotion.
- English voiceover (TTS), Traditional Chinese subtitles.
- Subtitle band: y 930–1080. Nothing else goes there.
- Safe margin: 120 px left and right, 56 px top.

## Colour

| Token | Hex | Used for |
|---|---|---|
| paper | `#F4F5F7` | Background of every scene except the end card |
| card | `#FFFFFF` | Agent panes, permission card |
| mist | `#E4E7EC` | Secondary pills, secondary buttons |
| rule | `#C9CED6` | Connecting lines |
| ink | `#15171A` | Text; background of the end card |
| slate | `#68707C` | Labels and secondary text |
| cobalt | `#2B50EC` | What a person does: Sent, Approve, Always, the emphasised words of a headline |
| red | `#9B1B30` | Time and limits: the "single use · 7 days" stamp, the waiting hour; the install command |
| red-dark | `#E0637A` | The same red on the dark end card only, where `#9B1B30` is too dark to read |

Two accents only, and each has one meaning. No gradients, no brand colours.

## Type

All fonts are SIL OFL.

| Role | Font | Size / weight |
|---|---|---|
| Numeral | Newsreader Italic | 420 / 500 |
| Headline | Newsreader, second line italic | 96 / 500 |
| Title | Newsreader | 56 / 500 |
| UI large (a question) | IBM Plex Sans | 44 / 600 |
| UI (chat text) | IBM Plex Sans | 32 / 500 |
| Label, code | IBM Plex Mono | 24 / 500 |
| Subtitle | Noto Sans TC | 36 / 500 |

24 px is the smallest text allowed. The concept frames went down to 14 px; that does not survive X's video compression.

## Components

- **Agent pane**: 528×264 white card, radius 24, soft shadow. Top row: agent name in a mono pill on the left, owner's name on the right. One line of chat text. One pill at the bottom. No avatars, no logos, no app chrome.
- **Bridge pill**: the server is only ever a white pill reading "Pal-Bridge". Lines run from each pane to the pill, never pane to pane.
- **Permission card**: 1140 wide. A mono line saying whose agent asks, the question, three buttons: "Always" (cobalt), "Ask each time", "Never" (mist).
- **Numeral**: one giant italic "0" for "0 LLM calls on the bridge".
- **End card**: the only dark scene. Headline, install command, repo URL and licence, test note.

## Composition rules

- One idea per scene. If a scene needs a caption to explain a second thing, it is two scenes.
- At most three agent panes on screen.
- At most twelve words of on-screen text besides the UI itself.
- Elements are always level, never tilted.
- The opening scene (five scattered agent cards) is the only unsettled one; everything after it is level and calm.

## Motion

- Elements enter with a spring (`damping 18, stiffness 120`), sliding 32 px with an 8-frame fade.
- Two hard cuts in the whole video: apart → bridge, and product → end card. Both land on silence.
- Hold every headline for at least 0.8 s before the next element moves.
- Nothing may look instant where the product is not: show "at the next check" on a message.

## Sound

- Synthesized in code, no licensed music: a soft electric-piano fifth per act, a muted tap on each button, one blip when a message lands.
- 1.5 s of silence before "One more thing".

## Content rules that affect design

- Agent names are plain text. Only vendors that have completed a real cross-vendor run may appear (today: Muse only); two names may repeat across panes.
- People are Alan, Bob, Cara, Dan.
- The product is Pal-Bridge (renamed 2026-12-23). The video covers Phase 1 only.
- Agents may be shown messaging each other through the bridge pill. Do not show plans, calendars, free time, wishes or +1: Phase 2, out of all marketing since 2026-12-26.
