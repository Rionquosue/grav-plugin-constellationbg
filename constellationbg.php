<?php

declare(strict_types=1);

namespace Grav\Plugin;

use Grav\Common\Filesystem\Folder;
use Grav\Common\Plugin;
use Grav\Common\Utils;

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

    /** Palette colours and their defaults. */
    private const array COLORS = [
        'star_birth' => '#E4985F',
        'forming' => '#B1B2A4',
        'diffusing' => '#496C70',
        'young' => '#468997',
        'old' => '#709E9F',
        'glow' => '#121A1E',
    ];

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

    /**
     * The background's settings: the seed, Star Birth, the palette and the renderer. Colours that are not
     * hex colours fall back to their defaults.
     *
     * @return array{seed: int, star_birth: bool, colors: array<string, string>, renderer: string}
     */
    private function settings(): array
    {
        $config = $this->config->get('plugins.constellationbg', []);
        $colors = [];
        foreach (self::COLORS as $key => $default) {
            $value = trim((string) ($config['colors'][$key] ?? ''));
            $colors[$key] = preg_match('/^#[0-9a-f]{6}$/i', $value) ? $value : $default;
        }
        $seed = $config['seed'] ?? 1;

        return [
            'seed' => is_numeric($seed) ? max(0, min(4294967295, (int) $seed)) : 1,
            'star_birth' => (bool) ($config['star_birth'] ?? false),
            'colors' => $colors,
            'renderer' => in_array($config['renderer'] ?? 'auto', ['auto', 'webgl', 'canvas'], true) ? $config['renderer'] : 'auto',
        ];
    }

    /**
     * Adds the background's CSS and the loader, and hands the loader the marker path, the background's
     * HTML and the renderer's URL. The loader fetches the renderer only on a page that uses the marker.
     */
    public function onTwigSiteVariables(): void
    {
        $html = (string) file_get_contents(__DIR__ . '/bgfiles/constellation.html');
        $renderer = Utils::url('plugin://constellationbg/bgfiles/constellation.js');
        $config = json_encode(
            ['marker' => '/' . self::MARKER, 'html' => $html, 'renderer' => $renderer, 'settings' => $this->settings()],
            JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES | JSON_HEX_TAG | JSON_HEX_AMP
        );

        $assets = $this->grav['assets'];
        $assets->addCss('plugin://constellationbg/css/constellationbg.css');
        $assets->addCss('plugin://constellationbg/bgfiles/constellation.css');
        $assets->addInlineJs("window.ConstellationBG = {$config};");
        $assets->addJs('plugin://constellationbg/js/constellationbg.js', ['loading' => 'defer']);
    }
}
