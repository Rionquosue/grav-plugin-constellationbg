<?php

declare(strict_types=1);

namespace Grav\Plugin;

use Grav\Common\Filesystem\Folder;
use Grav\Common\Plugin;

/**
 * Constellation Background.
 *
 * Copies a marker image into the site Media library so the media picker lists it. Wherever the marker
 * is used as a background (an element's own background, or its ::before or ::after), the front end
 * replaces it with the HTML, CSS and JS in `bgfiles/`, sized to fill that background.
 */
class ConstellationbgPlugin extends Plugin
{
    /** The marker's path in the site Media library. */
    private const string MARKER = 'constellationbg/constellation.svg';

    public static function getSubscribedEvents(): array
    {
        return [
            'onPluginsInitialized' => ['onPluginsInitialized', 0],
        ];
    }

    public function onPluginsInitialized(): void
    {
        $this->installMarker();

        if ($this->isAdmin()) {
            return;
        }

        $this->enable([
            'onTwigSiteVariables' => ['onTwigSiteVariables', 0],
        ]);
    }

    /** Copies the marker into the site Media library when it is not there. */
    private function installMarker(): void
    {
        $media = $this->grav['locator']->findResource('media://', true, true);
        if (!\is_string($media) || $media === '') {
            return;
        }

        $target = $media . '/' . self::MARKER;
        if (is_file($target)) {
            return;
        }

        Folder::create(\dirname($target));
        copy(__DIR__ . '/bgfiles/constellation.svg', $target);
    }

    /** Adds the background's CSS and JS, and hands its HTML and the marker path to the loader. */
    public function onTwigSiteVariables(): void
    {
        $html = (string) file_get_contents(__DIR__ . '/bgfiles/constellation.html');
        $config = json_encode(
            ['marker' => '/' . self::MARKER, 'html' => $html],
            JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES | JSON_HEX_TAG | JSON_HEX_AMP
        );

        $assets = $this->grav['assets'];
        $assets->addCss('plugin://constellationbg/css/constellationbg.css');
        $assets->addCss('plugin://constellationbg/bgfiles/constellation.css');
        $assets->addInlineJs("window.ConstellationBG = {$config};");
        $assets->addJs('plugin://constellationbg/bgfiles/constellation.js', ['loading' => 'defer']);
        $assets->addJs('plugin://constellationbg/js/constellationbg.js', ['loading' => 'defer']);
    }
}
