# Constellation Background

A live HTML, CSS and JS background for [Grav](https://getgrav.org) that you pick with the media picker, like a background image.

## How it works

1. When the plugin is enabled, it copies its marker image to the site Media library as `constellationbg/constellation.svg`.
2. Pick that image in any media picker that sets a background, such as Wingspread's **Background Image**.
3. On the site, wherever the marker is a background (an element's own background, or its `::before` or `::after`), the plugin replaces it with the background in `bgfiles/`. The background fills the space the image had and follows its size.

The marker is copied again if it is deleted while the plugin is enabled. An existing file is never overwritten.

A site that swaps pages in place (such as Wingspread with In-page Navigation) dispatches `constellationbg:scan` on `document` after each swap. The loader then keeps the layers that still apply, adds any new ones and removes the rest; a removed galaxy stops and saves its clock, so the next one carries on from it.

## The background

A nebula of gas clouds and proto-stars, drawn in 3D with the browser's own WebGL2 or canvas (no libraries, nothing loaded from elsewhere):

* While the clouds are being built, a singularity holds at the core: a black hole with a turning disc of gas and specks falling in. Once the clouds are ready it collapses to a point, and every cloud and star bursts out of it, swirling out to its place, seen through a soft vignette with a noisy, boiling edge that opens out past the corners. Once everything has settled the vignette is gone and no longer drawn. With reduced motion set in the browser or system, the galaxy simply fades in. The opening plays on every full page load, whenever the script starts afresh. On a site that swaps pages in place (such as Wingspread's in-page navigation) the script keeps running, so a galaxy that comes back on a later page shows straight away. Either way the galaxy carries on turning from where the last page left it, and the clouds are kept in the browser, so they are ready sooner.
* The nebula turns and breathes very slowly, like a galaxy: a full turn takes about half an hour, so the motion only shows over minutes. The camera drifts gently too, so nearer clouds and stars slide past farther ones.
* Every shape is fractal noise, tuned so its outlines are as rough as those measured on real interstellar clouds (a contour dimension of about 1.36). A wispy haze, folded by domain warping and threaded with bright filaments, lies behind everything.
* The clouds over it are built in 3D, gathered in complexes of clumps within clumps: lumps of gas, dark dust lanes, and a few birth clouds shaped like the pillars and globules of star-forming regions. Each is a volume of 3D fractal noise, lit by the bright core. The gas glows where it absorbs the core's light, so a thin, sharp skin lights up on every lump the light reaches, while lumps behind lie in shadow. Just outside the lit skin, a thin halo of gas boiling off it glows a cooler colour, and fine strands run through the gas along the direction it flows away from the light. Each cloud is translucent by its depth, so what lies behind glows through, and each turns to keep its lit side facing the core as the galaxy turns.
* The birth clouds are in the Star Birth colour, their lit skins brightening to a pale gold.
* Proto-stars are coloured by spectral class, from blue-white O and B stars to orange K and M stars. The brightest have a soft four-point lens flare that turns with the galaxy and swells and fades as it turns. A still field of faint distant stars, warm and cool, lies behind them.
* Stars, star-birth glows and constellation lines are dimmed by the clouds in front of them, by how much light each cloud stops at that point, so they pass behind the clouds as well as in front.
* Moving the pointer, or a finger, across the background highlights the nearest constellation: faint lines join its stars and they glow. The highlight fades a couple of seconds after the pointer stops.
* It runs at up to 30 frames a second.
* **With WebGL** (where the browser runs it on a graphics card) the whole galaxy is drawn on one surface. During the burst the gas updates every frame. Once settled, the gas renders at 70% of the surface width and height and can reuse its last image for up to 100 ms. Stars and birth clouds continue moving every frame. WebGL cloud sprites are built at 1.5 times the Canvas resolution. The first visit builds the clouds for a little longer, and they're handed to the graphics card while the singularity holds; later visits load them from the browser.
* **With the canvas** (everywhere else) the gas moves by at most two pixels a second, so it is drawn at half resolution, a 24th at a time, nearest last, then sharpened, in a background worker where the site allows one. Each redraw fades in over the last by the same amount every frame, so the clouds glide rather than step. The birth clouds are drawn once each and moved every frame by the browser's compositor, so they glide at the full frame rate. Nothing is drawn while the background is off screen or the tab is hidden.
* The clouds are built in the background, birth clouds first, behind the singularity (for at most ten seconds; any still unbuilt then fade in when ready). Each is ray-marched at a lower resolution, then enlarged and sharpened, which costs far less than marching it at full size. They are built in up to four background workers where the site allows them (otherwise in short steps on the page), and kept in the visitor's browser (IndexedDB, about 5 MB for the canvas renderer and 11 MB for WebGL), so later visits show them at once. Each renderer's clouds are kept, so a visitor whose renderer changes doesn't wait for them to be built again. The kept clouds are replaced when the seed, the palette or the cloud builder changes.

## Settings

* **Seed:** the same seed always gives the same nebula and stars.
* **Star Birth:** off, star-birth regions glow steadily; on, they also flare up now and then.
* **Renderer:** Automatic (the default) draws with WebGL2 where the browser runs it on a graphics card, and with the canvas elsewhere. WebGL uses WebGL2 wherever the browser has it, even drawn without a graphics card, which is slow. Canvas always uses the canvas.
* **Palette:**
  * **Star Birth** (`#E4985F`): active star-birth regions and their flares.
  * **Forming Clouds** (`#B1B2A4`): highlights of gas clouds that are forming stars.
  * **Diffusing Clouds** (`#496C70`): gas clouds that thin out into the background.
  * **Young Clouds** (`#468997`): younger gas clouds.
  * **Old Clouds** (`#709E9F`): older gas clouds.
  * **Background Glow** (`#121A1E`): the glow of the gradient behind the nebula.

The sky behind the nebula is always black.

## Files

`bgfiles/` holds the background:

* `constellation.html`: the HTML put into each background (the gas canvas, the distant-stars canvas and the stars canvas). With WebGL, the renderer adds one canvas that draws all of it, and the stars canvas only shows the opening.
* `constellation.css`: its styles.
* `constellation.js`: its script, fetched only on pages that use the marker. Each background layer (`.constellationbg`) gets a `constellationbg:mount` event once the script has loaded; the script starts that layer from the event.
* `constellation.svg`: the marker image.

## Installation

Copy this repository to `user/plugins/constellationbg`.

Requires Grav 2.2.40 or later.

## Licence

MIT

## Sources

The shapes and lighting follow these:

* [Combes 1998](https://arxiv.org/abs/astro-ph/9804048) and [Sánchez, Alfaro & Pérez 2008](https://arxiv.org/abs/0803.1389): how rough cloud outlines are, which sets how fast the noise's octaves fade.
* [Tremblin et al. 2013](https://arxiv.org/abs/1311.3664): pillars point at the star that shapes them, globules are cometary, and the front is sharp on the star side.
* [Mizuta et al. 2006](https://arxiv.org/abs/astro-ph/0604545): the ionization front is a thin layer.
* [Inigo Quilez, domain warping](https://iquilezles.org/articles/warp).
* [Scratchapixel, volume rendering](https://scratchapixel.com/lessons/3d-basic-rendering/volume-rendering-for-developers/volume-rendering-3D-density-field.html): light through gas falls off exponentially with its depth (Beer-Lambert).
* Levine & Luong, Rendering a Nebula (Stanford): perturbing where the noise is sampled gives better shapes than perturbing the density.


### Release assets

The release workflow minifies the background renderer in the staged zip using the locked Terser version in `.github/build`. Development installs use the readable source. Both use browser-native Canvas and WebGL. The worker scripts share functions with the main thread through their source text. When adding a free variable to those functions, include its binding in the worker source and in the minifier's reserved names.
