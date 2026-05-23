# wow-api-mcp

[![npm version](https://img.shields.io/npm/v/wow-api-mcp)](https://www.npmjs.com/package/wow-api-mcp)
[![npm downloads](https://img.shields.io/npm/dt/wow-api-mcp)](https://www.npmjs.com/package/wow-api-mcp)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

MCP server for World of Warcraft API data. Parses the [ketho.wow-api](https://marketplace.visualstudio.com/items?itemName=ketho.wow-api) VS Code extension's annotations and exposes structured WoW API data through queryable tools — including deprecated functions, replacements, parameter types, return types, game version compatibility, enums, events, and widget methods.

Built to give AI agents (Claude Code, Claude Desktop, etc.) accurate, structured WoW API data without relying on wiki template parsing.

## Quick Start

### 1. Install the VS Code extension

The server reads WoW API data from the [ketho.wow-api](https://marketplace.visualstudio.com/items?itemName=ketho.wow-api) VS Code extension. Install it first:

```bash
code --install-extension ketho.wow-api
```

### 2. Add to your MCP client

**Claude Code** — add to your project's `.mcp.json`:

macOS / Linux:
```json
{
  "mcpServers": {
    "wow-api": {
      "command": "npx",
      "args": ["wow-api-mcp"]
    }
  }
}
```

Windows:
```json
{
  "mcpServers": {
    "wow-api": {
      "command": "cmd",
      "args": ["/c", "npx", "wow-api-mcp"]
    }
  }
}
```

### 3. Restart your MCP client

Restart Claude Code (or whichever client you're using) and the tools will be available.

## Features

- **Deprecated function tracking** — know instantly if an API is deprecated, what replaced it, and which patch changed it
- **Full function signatures** — parameters with types, optional flags, defaults, and return values
- **Game version awareness** — see if a function exists in Mainline, Vanilla, or Mists
- **Namespace browsing** — explore all 260+ C_ namespaces
- **Widget API** — look up methods for any UI widget class (Frame, Button, etc.)
- **Enum resolution** — get actual values for any WoW enum
- **Event payloads** — see what parameters each frame event passes

## Tools

| Tool | Description |
|---|---|
| `lookup_api(name, flavor?)` | Look up a function by exact or partial name. Pass `flavor` to scope to a single Townlong-Yak snapshot |
| `search_api(query, flavor?)` | Full-text search across API names and descriptions |
| `list_deprecated(filter?)` | List deprecated functions with replacements |
| `get_namespace(name)` | Get all functions in a C_ namespace (or `"list"` for all) |
| `get_widget_methods(widget_type)` | Get widget class methods (or `"list"` for all) |
| `get_enum(name, flavor?)` | Look up enum values |
| `get_event(name, flavor?)` | Look up event payload parameters |
| `list_flavors()` | List every configured Townlong-Yak flavor with its build id, version, and load state |
| `compare_flavors(name)` | Diff a single function's signature across every Townlong-Yak snapshot |

### Townlong-Yak flavor keys

The `flavor` parameter accepts one of:

| Key | Label | Live build (as of 2026-05) |
|---|---|---|
| `vanilla` | Classic Era / SoD / Hardcore | `1.15.8.65888` |
| `tbc` | Burning Crusade Classic | `2.5.5.67511` |
| `wrath` | Wrath of the Lich King Classic | `3.4.5.62256` |
| `cata` | Cataclysm Classic | `4.4.2.60895` |
| `mists` | Mists of Pandaria Classic | `5.5.3.67509` |
| `retail` | Retail (The War Within) | `12.0.7.67669` |

When a flavor is passed, results come from that flavor's `Blizzard_APIDocumentationGenerated/*.lua` snapshot, which is Blizzard's own machine-generated reference. If the flavor's snapshot has not been downloaded yet (see below) the call falls back to the merged ketho.wow-api index with a clear note.

### First-run cache

On startup the server tries to load a per-flavor FrameXML snapshot from `~/.cache/wow-api-mcp/townlong-yak/<buildId>/`. If the cache is empty, downloads need to happen out-of-band, e.g.:

```bash
node -e "import('./src/townlong-yak/fetcher.mjs').then(m => m.ensureAllBuilds({ gapMs: 16*60*1000 }))"
```

Townlong-Yak ships each build as a single ZIP at `/framexml/<buildId>/get` (~4-8 MB compressed per Classic build, ~8 MB for retail). Per-IP requests to that endpoint are rate-limited at roughly one request per 15 minutes (HTTP 429 with `Retry-After: 900`), so the fetcher waits 16 minutes between flavors by default. Plan for ~90 minutes to populate all six. Disk usage is roughly 30-40 MB after extraction; only the original ZIPs are stored, individual API doc files are read on demand.

Set `WOW_API_TY_REFRESH=1` to force the next call to redownload every flavor.

## Usage Examples

```
> lookup_api("IsSpellKnown")

[DEPRECATED] IsSpellKnown
  Replaced by: C_SpellBook.IsSpellInSpellBook
  Replacement docs: https://warcraft.wiki.gg/wiki/API_C_SpellBook.IsSpellInSpellBook
  Parameters:
    spellID: number
    isPet: boolean
  Returns:
    isInSpellBook: boolean

> lookup_api("C_SpellBook.IsSpellKnown")

C_SpellBook.IsSpellKnown
  Description: Returns true if a player knows a spell...
  Wiki: https://warcraft.wiki.gg/wiki/API_C_SpellBook.IsSpellKnown
  Game versions: Mainline, Vanilla, Mists
  Parameters:
    spellID: number
    spellBank?: Enum.SpellBookSpellBank -- Default = Player
  Returns:
    isKnown: boolean

> list_deprecated("Spell")

9 deprecated function(s) matching "Spell":
IsSpellOverlayed -> C_SpellActivationOverlay.IsSpellOverlayed [patch 11.2.0]
IsPlayerSpell -> C_SpellBook.IsSpellKnown
IsSpellKnown -> C_SpellBook.IsSpellInSpellBook
...

> get_enum("SpellBookSpellBank")

Enum.SpellBookSpellBank:
  Player = 0
  Pet = 1

> list_flavors()

Townlong-Yak FrameXML snapshots configured for 6 flavor(s):

  vanilla (Classic Era / SoD / Hardcore)
    build: 65888  version: 1.15.8.65888  date: 2026-02-11  status: OK
    files: 425  functions: 3096  events: 1271  tables: 923
  tbc (Burning Crusade Classic / Anniversary)
    build: 67511  version: 2.5.5.67511  date: 2026-04-30  status: OK
    files: 455  functions: 3477  events: 1398  tables: 1037
  ...

> lookup_api("C_Item.GetItemInfoInstant", flavor: "mists")

C_Item.GetItemInfoInstant  (townlong-yak: 5.5.3.67509)
  System: Item
  Parameters:
    itemInfo: ItemInfo
  Returns:
    itemID: number
    itemType: cstring
    itemSubType: cstring
    ...

> compare_flavors("C_Item.GetItemInfoInstant")

# vanilla - Classic Era (1.15.8.65888)
C_Item.GetItemInfoInstant ...

# mists - Mists of Pandaria Classic (5.5.3.67509)
C_Item.GetItemInfoInstant ...

# retail - Retail (12.0.7.67669)
C_Item.GetItemInfoInstant ...
```

## Data

Two complementary sources are merged at startup:

1. The [ketho.wow-api](https://marketplace.visualstudio.com/items?itemName=ketho.wow-api) VS Code extension provides hand-curated LuaLS annotations with deprecation pointers, wiki links, widget hierarchy, and CVar lists.
2. [Townlong-Yak's FrameXML mirror](https://www.townlong-yak.com/framexml/) ships Blizzard's own machine-generated `Blizzard_APIDocumentationGenerated/*.lua` reference for every live patch. The MCP downloads one build per flavor (`vanilla`, `tbc`, `wrath`, `cata`, `mists`, `retail`) and overlays it onto the ketho data so per-build signatures can be inspected without leaving the server.

Indexes the full WoW API from the extension's LuaLS annotations:

- **8,000+ functions** with full signatures, parameters, return types, and wiki links
- **90+ deprecated functions** with replacement function, replacement URL, and deprecation patch version
- **260 C_ namespaces** (C_SpellBook, C_Item, C_Spell, etc.)
- **860+ widget types** with methods (Frame, Button, ScriptRegion, etc.)
- **843 enums** with values (Enum.SpellBookSpellBank, etc.)
- **1,716 events** with payload parameters (ADDON_LOADED, PLAYER_LOGIN, etc.)
- **1,591 CVars**
- **Game version compatibility** per function (Mainline, Vanilla, Mists)

## Other MCP Clients

### Claude Desktop

Add to your config file:

- **Windows**: `%APPDATA%\Claude\claude_desktop_config.json`
- **macOS**: `~/Library/Application Support/Claude/claude_desktop_config.json`

macOS / Linux:
```json
{
  "mcpServers": {
    "wow-api": {
      "command": "npx",
      "args": ["wow-api-mcp"]
    }
  }
}
```

Windows:
```json
{
  "mcpServers": {
    "wow-api": {
      "command": "cmd",
      "args": ["/c", "npx", "wow-api-mcp"]
    }
  }
}
```

### VS Code (Copilot / Other MCP Clients)

Add to your workspace `.vscode/mcp.json`:

macOS / Linux:
```json
{
  "servers": {
    "wow-api": {
      "command": "npx",
      "args": ["wow-api-mcp"]
    }
  }
}
```

Windows:
```json
{
  "servers": {
    "wow-api": {
      "command": "cmd",
      "args": ["/c", "npx", "wow-api-mcp"]
    }
  }
}
```

## Configuration

### Extension Discovery

The server auto-discovers the `ketho.wow-api` extension from these locations:
- `~/.vscode/extensions/` (VS Code)
- `~/.vscode-insiders/extensions/` (VS Code Insiders)
- `~/.vscode-oss/extensions/` (VS Code OSS / VSCodium)
- `~/.cursor/extensions/` (Cursor)

If your extension is installed elsewhere, set the `WOW_API_EXT_PATH` environment variable:

```json
{
  "mcpServers": {
    "wow-api": {
      "command": "cmd",
      "args": ["/c", "npx", "wow-api-mcp"],
      "env": {
        "WOW_API_EXT_PATH": "/path/to/ketho.wow-api-0.22.1"
      }
    }
  }
}
```

### Auto-allow Tools (Claude Code)

To skip permission prompts, add to `.claude/settings.local.json`:

```json
{
  "permissions": {
    "allow": ["mcp__wow-api__*"]
  }
}
```

## Updating

The server reads from the installed VS Code extension at startup. When the extension updates (typically with major WoW patches):

1. Update the extension in VS Code
2. Restart your MCP client

The server picks up the latest data automatically.

## Development

To run from source:

```bash
git clone https://github.com/Wutname1/wow-api-mcp.git
cd wow-api-mcp
npm install
node src/index.mjs
```

## License

MIT
