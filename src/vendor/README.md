These two files are copied from Webamp (captbaritone/webamp), which ports
Nullsoft's vis_classic / WACUP FFTNullsoft so the main-window visualizer
matches Winamp 2.x. We use them to draw the same Spectrum Analyzer and
Oscilloscope in the larger Milkdrop window, scaled up with nearest-neighbor
pixels (the idea behind Nullsoft Tiny Fullscreen / vis_nsfs).

Source:
  packages/webamp/js/components/VisPainter.ts
  packages/webamp/js/components/FFTNullsoft.ts
