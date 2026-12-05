# Constellation Background

A live HTML, CSS and JS background for [Grav](https://getgrav.org) that you pick with the media picker, like a background image.

## How it works

1. When the plugin is enabled, it copies its marker image to the site Media library as `constellationbg/constellation.svg`.
2. Pick that image in any media picker that sets a background, such as Wingspread's **Background Image**.
3. On the site, wherever the marker is a background (an element's own background, or its `::before` or `::after`), the plugin replaces it with the background in `bgfiles/`. The background fills the space the image had and follows its size.

The marker is copied again if it is deleted while the plugin is enabled. An existing file is never overwritten.

## The background

`bgfiles/` holds the background:

* `constellation.html`: the HTML put into each background.
* `constellation.css`: its styles.
* `constellation.js`: its script. Each background layer (`.constellationbg`) gets a `constellationbg:mount` event when it is added; the script sets up that layer from the event.
* `constellation.svg`: the marker image.

## Installation

Copy this repository to `user/plugins/constellationbg`.

Requires Grav 2.2.40 or later.

## Licence

MIT
