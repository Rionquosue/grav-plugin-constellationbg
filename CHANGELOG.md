# v0.1.10
## 12/09/2026

1. [](#improved)
    * Resizing the window is smooth: while it's being resized the camera keeps its size, centred (shrinking only clips the edges), and is resized to the window once resizing pauses for 200 ms
    * When the window grows past the camera during a resize, the camera is resized at once to 1.5 times the window, so the edges never show black

# v0.1.9
## 12/08/2026

1. [](#bugfix)
    * WebGL looks the same as v0.1.7 again: the gas is drawn at full resolution, the clouds at their earlier detail, and the stars keep their colour over bright gas.
    * A background whose marker is centred with a CSS transform (or has margins) stays centred, including after a resize; a fixed body background stays in place while scrolling.
    * Backgrounds in hidden product views start only when first shown, instead of each starting its own renderer on page load. A removed background stops at once and releases its worker and WebGL context.

# v0.1.8
## 12/08/2026

1. [](#improved)
    * Reuse settled WebGL gas between frames while keeping stars and pointer highlights animated. Reduce cloud texture memory and avoid drawing offscreen.
    * Stream cloud generation one slice at a time and move Canvas sharpening readback into a worker where supported. Retain the pixel-buffer and main-thread fallbacks.
    * Ship a smaller renderer in the release archive while preserving readable development source.

# v0.1.7
## 12/06/2026

1. [](#bugfix)
    * Keep the full-screen galaxy and its camera framing stable when phone toolbars move in wide layouts, including desktop-site mode. Desktop windows still respond to changes in height.

# v0.1.6
## 12/06/2026

1. [](#bugfix)
    * Keep the full-screen mobile background at a fixed pixel size while browser controls show or hide. Recalculate the size when the screen rotates or the viewport width changes.

# v0.1.5
## 12/06/2026

1. [](#bugfix)
    * Keep full-screen fixed mobile backgrounds at a stable size while the browser toolbar moves. Skip duplicate canvas resizes and redraw real size changes in the same animation frame.

# v0.1.4
## 12/06/2026

1. [](#improved)
    * The clouds are built in up to four background workers at once: on a first visit the clouds are ready in under half the time with WebGL, and a third sooner with the canvas
    * WebGL: the clouds are handed to the graphics card while the singularity holds, so the first frame of the galaxy no longer stalls; the sharpening reads four samples instead of nine (same result); the canvas renderer's unused surfaces and worker are no longer made (about 45 MB less memory)
    * Later visits read the kept clouds in one step, and the canvas and WebGL renderers' clouds are both kept, so switching renderer doesn't rebuild them
2. [](#bugfix)
    * WebGL: overlapping birth clouds are layered in the same order as with the canvas

# v0.1.3
## 12/06/2026

1. [](#new)
    * WebGL2 renderer: the whole galaxy on one surface, the gas redrawn in full every frame at full resolution from clouds built at twice the resolution, so it moves smoothly and looks crisper. Used where the browser runs WebGL on a graphics card; the canvas renderer everywhere else
    * **Renderer** setting: Automatic, WebGL or Canvas
    * Works with sites that swap pages in place (such as Wingspread's in-page navigation): a `constellationbg:scan` event on `document` mounts the background on new content, and a galaxy whose layer leaves the page stops and hands its clock to the next one
2. [](#improved)
    * The opening plays on every full page load, instead of once per browser tab; only a galaxy mounted again while the script is still running (in-page navigation) skips it

# v0.1.2
## 12/05/2026

1. [](#bugfix)
    * The gas no longer ticks about once a second: each redraw used to flash in for one frame before fading in, and the hand-over between redraws held or jumped for a frame
    * The birth clouds glide at the full frame rate instead of stepping a few times a second, and cost less to draw

# v0.1.1
## 12/05/2026

1. [](#bugfix)
    * A background in a hidden element (such as a closed Wingspread product view) no longer throws errors; it is drawn once it is shown

# v0.1.0
## 12/05/2026

1. [](#new)
    * Copies a marker image to the site Media library (`constellationbg/constellation.svg`) so the media picker lists it
    * Wherever the marker is a background (an element's own, or its `::before` or `::after`), replaces it with the live background in `bgfiles/`, sized to fill it
    * Cosmic background: a slowly turning 3D nebula of gas clouds, dark dust lanes and a few birth clouds shaped like the pillars and globules of star-forming regions, each built as a volume of 3D fractal noise as rough as real cloud outlines and lit by the core, over a wispy haze, and proto-stars coloured by spectral class (the brightest with a lens flare that turns with the galaxy) over a field of faint distant stars, drawn with the browser's canvas at up to 30 frames a second
    * Moving the pointer or a finger across it highlights the nearest constellation
    * While the clouds are built, a singularity holds at the core, then collapses and the clouds and stars burst out of it to their places through a noisy vignette that is dropped once they settle (a fade with reduced motion)
    * Stars and constellation lines are dimmed by the clouds in front of them; each gas redraw fades in over the last, and the camera drifts gently for parallax
    * The clouds are built in a background worker and kept in the browser's IndexedDB (about 5 MB), so later visits skip the build
    * The opening plays once per browser tab; later pages of the site show the galaxy straight away, turned to where the last page left it
    * The renderer is only downloaded on pages that use the marker
    * **Seed**, **Star Birth** and a six-colour **Palette** setting
