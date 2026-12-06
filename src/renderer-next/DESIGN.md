# CogSeed Desktop Design System (`renderer-next`)

## Aesthetic Direction: macOS Floating Inset Canvas + Purified Jade

Distilled from flagship native desktop tools (**Arc / Dia**, **Craft**, **Claude Desktop**, **Linear**, **Cherry Studio**), CogSeed pairs a translucent atmospheric window shell with crisp floating inset canvases and a restrained **CogSeed Jade** accent.

## Color Tokens

### Light Mode (Pure Alabaster + Crisp White)
- `--bg-shell`: `#f2f4f7` with subtle top-left radial jade ambient light (`rgba(13, 148, 104, 0.085)`)
- `--bg-canvas`: `#ffffff` (Floating Inset Canvas surface)
- `--bg-surface`: `#ffffff` (raised active cards, composer dock, popovers)
- `--bg-inset`: `#f1f5f9` (user message bubble, segmented tracks, code/input wells)
- `--bg-code`: `#f8fafc`
- `--text-primary`: `#0f172a`
- `--text-secondary`: `#475569`
- `--text-muted`: `#64748b`
- `--text-faint`: `#94a3b8`
- `--accent`: `#0d9468` (Purified CogSeed Jade)
- `--accent-hover`: `#0a7c56`
- `--accent-soft`: `rgba(13, 148, 104, 0.10)`
- `--accent-text`: `#0a7452`
- `--ink-cta`: `#0f172a` / `--ink-cta-text`: `#ffffff`

### Dark Mode (Deep Ink + Luminous Celadon)
- `--bg-shell`: `#0a0c0e` with subtle top-left radial jade ambient light (`rgba(34, 197, 139, 0.09)`)
- `--bg-canvas`: `#121519` (Floating Inset Canvas surface with `inset 0 1px 0 rgba(255, 255, 255, 0.05)`)
- `--bg-surface`: `#181c21`
- `--bg-inset`: `#191e24`
- `--bg-code`: `#0e1115`
- `--text-primary`: `#f1f5f9`
- `--text-secondary`: `#a5b2c2`
- `--text-muted`: `#748296`
- `--text-faint`: `#4b5768`
- `--accent`: `#22c58b`
- `--accent-hover`: `#34d399`
- `--accent-soft`: `rgba(34, 197, 139, 0.14)`
- `--accent-text`: `#5eead4`
- `--ink-cta`: `#f1f5f9` / `--ink-cta-text`: `#0a0c0e`

## Layout Architecture

1. **Shell (`App.tsx`)**: Full-bleed atmospheric shell (`p-2` around the floating main stage, `gap-2` between primary canvas and companion Workbench canvas). On macOS Electron, `titleBarStyle: 'hiddenInset'` + `vibrancy: 'sidebar'` blends natively with the desktop.
2. **Icon Rail (`52px`, `IconRail.tsx`)**: Always anchored on the far left with the glossy Jade Seed brand mark, 4 primary navigation icons (with left-edge active jade pill), and bottom theme switcher + settings trigger. Uses `<nav>` semantics.
3. **Secondary Pane (`BotRosterSidebar.tsx`)**: Translucent collapsible pane (`Cmd+B`) displaying search (`Cmd+K`), raised-card Personal BOTs list, quick-switch Spaces dots (eliminating dead vertical void), and compact workspace footer.
4. **Floating Inset Canvas**: Every primary view (`Thread`, `Knowledge`, `Routines`, `Capabilities`, `Settings`) renders inside a rounded `14px` floating canvas with hairline border and soft elevation—zero flat 1px full-bleed grid splitting.
5. **Reading Comfort & Micro-Interactions**:
   - Conversation timeline applies a soft top/bottom fade mask (`mask-image`) so scrolled lines never hard-cut under the header.
   - Empty threads render a ceremonial ambient-glow welcome state with interactive starter cards.
   - Knowledge & Library uses a Craft-style 2-pane split (directory + focused reader/editor).
   - Settings uses a single clean horizontal segmented tab bar inside the floating canvas—zero nested double sidebars.
   - Workbench / Artifact panel opens as a peer floating rounded canvas alongside the conversation.
