# Peking University Yanyuan Map Package

This package is a self-contained GOD v1 map package for a stylized Peking University Yanyuan campus. All 17 layers use one local campus tileset. Character sprites and the collision grid are included for offline replay and live simulation.

It is not a surveyed GIS map. The layout preserves simulation-friendly PKU semantics: West Gate, East Gate, South Gate, Weiming Lake, Boya Pagoda, PKU Library, Centennial Hall, teaching buildings, dormitory, canteen, gym, lab, offices, and a campus green.

## Files

- `map.yaml` - semantic manifest with spawn points, locations, aliases, interactions, and asset paths.
- `visuals/map.json` - orthogonal Tiled JSON, 140x100 tiles, 32px tile size.
- `visuals/map_assets/pku_generated/pku_full_map_tileset.png` - high-detail PKU campus render sliced into a 32px Tiled tileset for the assembled replay map.
- `characters/*.png` - generated 32px PKU character spritesheets.

## Optional authoring sheets

For custom Tiled edits, extract the [full PKU map pack](https://github.com/XiaoLuoLYG/GOD/releases/download/public-site-packs/pku-map-pack.zip) into a separate folder and open its `visuals/map.json`. The pack includes the 18 additional exterior, interior, room-builder and block sheets. The [v0.3.1 source](https://github.com/XiaoLuoLYG/GOD/tree/v0.3.1/agentsociety/custom/maps/pku) also contains these files.

## Validation

```bash
uv run python scripts/validate_map_package.py custom/maps/pku
```

## Notes

Location anchors are placed on walkable paths adjacent to landmark footprints so agents can route to them. Replay marker overlays are intentionally not used, matching The Ville's visual presentation.
