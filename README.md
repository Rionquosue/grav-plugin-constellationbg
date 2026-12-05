# Constellation Background

A live HTML, CSS and JS background for [Grav](https://getgrav.org) that you pick with the media picker, like a background image.

## How it works

1. When the plugin is enabled, it copies its marker image to the site Media library as `constellationbg/constellation.svg`.
2. Pick that image in any media picker that sets a background, such as Wingspread's **Background Image**.
3. On the site, wherever the marker is a background (an element's own background, or its `::before` or `::after`), the plugin replaces it with the background in `bgfiles/`. The background fills the space the image had and follows its size.

The marker is copied again if it is deleted while the plugin is enabled. An existing file is never overwritten.

## The background

A nebula of gas clouds and proto-stars, drawn in 3D with the browser's own canvas (no libraries, nothing loaded from elsewhere):

* The nebula turns and breathes very slowly, like a galaxy: a full turn takes about half an hour, so the motion only shows over minutes.
* The gas is wispy, threaded with bright filaments. Dark dust lanes cross it, glowing in the Star Birth colour round their edges, as if lit from behind.
* A few sharp-edged birth clouds, in the Star Birth colour, brighten to a pale yellow on the side facing the star that lights them.
* Proto-stars are coloured by spectral class, from blue-white O and B stars to orange K and M stars. The brightest have a soft four-point lens flare that turns with the galaxy and swells and fades as it turns. A still field of faint distant stars, warm and cool, lies behind them.
* Moving the pointer, or a finger, across the background highlights the nearest constellation: faint lines join its stars and they glow. The highlight fades a couple of seconds after the pointer stops.
* It runs at up to 30 frames a second. The gas is drawn at quarter resolution, a sixth at a time, and nothing is drawn while the background is off screen or the tab is hidden.

## Settings

* **Seed:** the same seed always gives the same nebula and stars.
* **Star Birth:** off, star-birth regions glow steadily; on, they also flare up now and then.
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

* `constellation.html`: the HTML put into each background (the gas canvas, the distant-stars canvas and the stars canvas).
* `constellation.css`: its styles.
* `constellation.js`: its script. Each background layer (`.constellationbg`) gets a `constellationbg:mount` event when it is added; the script starts that layer from the event.
* `constellation.svg`: the marker image.

## Installation

Copy this repository to `user/plugins/constellationbg`.

Requires Grav 2.2.40 or later.

## Licence

MIT
