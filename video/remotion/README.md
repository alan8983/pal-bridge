# Pal-Bridge film

32 seconds, 1920x1080, 30 fps, music only. Built with [Remotion](https://www.remotion.dev); every frame is drawn in code.

- `src/Film.tsx`: the film. `src/kit.tsx`: palette, type, timing helpers.
- `build_music.py`: synthesises `public/music.wav` (needs numpy). 120 BPM, so one beat is 15 frames; all cuts sit on it.

```console
npm install
npx remotion studio
npx remotion render Film out/film.mp4
```

Remotion has its own licence: free for individuals and small companies, see [its terms](https://github.com/remotion-dev/remotion/blob/main/LICENSE.md).
