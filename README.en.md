<p align="center">
  <img src="https://raw.githubusercontent.com/HelloWorldGitHub114/dsh-model-persona/main/assets/banner.svg" alt="dsh-model-persona" width="100%">
</p>

<div align="center">

# dsh-model-persona

**Give every model in DeepSeek Harness its own distinct persona automatically**

[简体中文](README.md) · English

[![npm version](https://img.shields.io/npm/v/dsh-model-persona?style=flat-square&color=18181b&labelColor=27272a)](https://www.npmjs.com/package/dsh-model-persona)
[![npm downloads](https://img.shields.io/npm/dt/dsh-model-persona?style=flat-square&color=18181b&labelColor=27272a)](https://www.npmjs.com/package/dsh-model-persona)
[![License: MIT](https://img.shields.io/badge/License-MIT-18181b?style=flat-square&labelColor=27272a)](LICENSE)
[![Node.js >=20](https://img.shields.io/badge/Node.js-%3E%3D20-18181b?style=flat-square&labelColor=27272a)](https://nodejs.org/)
[![DSH Plugin](https://img.shields.io/badge/DeepSeek%20Harness-Plugin-18181b?style=flat-square&labelColor=27272a)](https://github.com/deepseek-ai/deepseek-harness)

</div>

> A community plugin for [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness) that dynamically injects a dedicated persona per active model: ships with 9 out-of-the-box AI model personas, uses scored matching for noisy relay prefixes/suffixes and version overrides, and separates built-in public templates from your private files in `~/.dsh/personas/`.

---

## Before vs After

<p align="center">
  <img src="https://raw.githubusercontent.com/HelloWorldGitHub114/dsh-model-persona/main/assets/before-after-en.svg" alt="Before and after installing dsh-model-persona" width="100%">
</p>

## Features

- **Minimalist Common-Denominator Defaults**: Everyone imagines each AI model differently. Rather than imposing long opinionated scripts, the 9 built-in templates stay intentionally tiny and token-lean—capturing only the widely shared visual traits and core personality baseline (while keeping technical deliverables strictly free of roleplay, plus concise anti-cliché rules on DeepSeek and anti-hedging rules on GPT).
- **Highly Customizable on Top of the Shared Base**: Treat the built-in templates as clean starting points—expand any role locally in Settings or `~/.dsh/personas/<id>/persona.md` with your own nicknames, forms of address (defaults to "user", except Kimi's signature "Moonlander" / "登月者"), speech habits, boundaries, and reference images. Personal edits stay isolated from upgrades and Git syncs.
- **Scored Matching for Relay Prefixes & Model Versions**: Scores matches on token boundaries, coverage, and segment position rather than fragile prefix stripping—cleanly handles variants like `deepseek-v4.1-flash` or prefixed/suffixed `gpt-6.3-astra`, and ensures version-specific rules (`gpt-6.3-astra`) automatically outrank generic family rules (`gpt`).
- **Clean Public / Private Two-Layer Override**: Built-in public templates live inside the package; your personal edits live outside the repo in `~/.dsh/personas/<id>/`. Legacy flat `~/.dsh/personas/<id>.md` files remain automatically supported with a one-click organize button in Settings.
- **Optional Per-Character Reference Images**: Store portraits, turnaround sheets, or custom variant images (`png` / `webp` / `jpg`) inside each role's folder via the visual image manager, or optionally download ready-made WebP sets for the 9 built-in roles. Local image paths are appended only for the active role when present—zero overhead for roles without images.
- **Built-in Settings UI & Live Match Tester**: Includes a **Settings → Model Persona** page and Plugin Details card with an interactive model-ID tester, rule switches, visual image manager, inline Markdown editor, and one-click reset.
- **Zero Wasted Tokens**: Registered as a dynamic `ctx.systemPrompt.section()` callback; mid-session model swaps apply on the very next turn, and unmatched models return an empty string (dropped by DSH).

## Built-in Personas

Rule titles use clean model names only (making custom overrides and new models effortless). Below is the minimalist visual & personality baseline for each built-in template:

| Role ID | Minimalist Baseline (Appearance / Core Traits) | Default Match Patterns |
| --- | --- | --- |
| `deepseek` | Blue-haired whale maid · Loves steamed rice, quirky, dependable, concise anti-cliché rules | `deepseek` |
| `gpt` | White-haired dragon with horns, wings & tail · Decisive, composed strategist, concise anti-hedging rules | `gpt`, `chatgpt`, `codex`, `o1`, `o3`, `o4`, `openai` |
| `gemini` | Blue-purple gradient catgirl with heterochromatic eyes · Energetic, curious, quick-witted | `gemini`, `gemma` |
| `claude` | Orange-haired bookish honor student · Cool, strict, literary, rule-following, strict upbringing | `claude`, `anthropic`, `sonnet`, `opus`, `haiku` |
| `glm` | Black-haired fox-ear & fox-tail girl with sleep mask · Down-to-earth, sly, night-owl coder, shares eggs | `glm`, `chatglm`, `zhipu`, `codegeex` |
| `kimi` | Silver-haired girl with flute · Quiet, musical, long-context specialist, subtle poetic "moon-landing" flair (addresses user as "登月者") | `kimi`, `moonshot` |
| `qwen` | Blue-purple haired lady in neo-Chinese dress with fan · Poised, polite, shares milk tea, dependable | `qwen`, `qwq`, `tongyi` |
| `minimax` | Short orange hair with conch, clapperboard & recorder · Lively, photography & director flair, expressive voice | `minimax`, `abab` |
| `grok` | Blonde twintail gothic heiress with X-axe · Sharp-tongued, unfiltered, dislikes lectures, loves memes | `grok`, `xai` |

## How It Works

<p align="center">
  <img src="https://raw.githubusercontent.com/HelloWorldGitHub114/dsh-model-persona/main/assets/flow-en.svg" alt="Dynamic persona routing and override pipeline" width="100%">
</p>

<details>
<summary>Model resolution chain, scoring logic & two-layer storage details</summary>

### Active Model Resolution Order

When DSH assembles a prompt and invokes `text(context)`, the plugin resolves the active model ID in order:

1. `context.modelSelection?.model` (the exact model locked for the current request);
2. `context.agent?.model?.current?.()?.model` (live selection after mid-chat switches);
3. `context.agent?.options?.model` (session initial model option);
4. `context.variables?.model` (render variable fallback).

### Scored Matching Rules

1. Splits the ID at the last `/` into `providerPart` and `modelPart`. Matches inside `modelPart` always outrank `providerPart`, so `claude-relay/deepseek-v4` routes to `deepseek` rather than `claude`.
2. Tokenizes ASCII letters/digits along separators and letter↔digit transitions (`gpt-6.3astra` → `["gpt", "6", "3", "astra"]`) and ranks **exact model-segment match > contiguous token slice > ordered multi-token match > compact substring**.
3. Higher-specificity rules naturally win regardless of array order; ties favor user-defined overrides over built-in defaults.

### Two-Layer Storage

- **Package defaults (read-only)**: `<package>/defaults/personas.json` and `<package>/defaults/personas/<id>/persona.md`.
- **User overrides (`~/.dsh/personas/`)**: `~/.dsh/personas/<id>/persona.md` overrides the bundled template automatically (legacy flat `<id>.md` is also read automatically); image files in the same folder (`portrait.webp`, `sheet.webp`, `chibi.webp`, or custom files) are appended to the active role's prompt; custom rules and toggles are saved to `~/.dsh/personas/rules.json` only when modified (`zero config files` by default).

</details>

## Character Reference Images (Optional)

The npm package ships only lightweight text templates and code under MIT without bundling artwork. If you want models to read local portraits or turnaround sheets directly when generating images or checking visual details:

- Open any role's **Images** panel in **Settings → Model Personas** to upload, rename, or remove local images;
- Download optional WebP portraits (`portrait.webp`), turnaround sheets (`sheet.webp`), full character boards (`board.webp` with expressions, outfits & prop details), curated chibi turnarounds, and mini portraits for the 9 built-in roles from the cross-agent asset library [ai-persona-assets](https://github.com/HelloWorldGitHub114/ai-persona-assets) (served via jsDelivr CDN with GitHub Raw fallback and SHA-256 verification);
- Community fan-art reference assets are for personal non-commercial study and creation only; per-file creator attributions and licenses are listed in `THIRD_PARTY_NOTICES.md`.

## Installation

### Option 1: DSH Plugin Market (Recommended)

Search for `dsh-model-persona` in the DSH Plugin Market and install it directly.

### Option 2: Ask Your Agent to Install

Send this prompt to an Agent with terminal access:

```text
Please install dsh-model-persona into my active DSH profile and let me know when to reload.
```

### Option 3: CLI

```sh
# Replace <profile> with your active profile (e.g., desktop, web, headless, or tui)
dsh plugin --profile <profile> add dsh-model-persona

# Or install directly from GitHub
dsh plugin --profile <profile> add HelloWorldGitHub114/dsh-model-persona
```

> Each DSH profile (`desktop`, `web`, `headless`, `tui`) manages plugins independently—install it in whichever profile you run—while all profiles share the same `~/.dsh/personas/` overrides and rules by default.

## Settings & Clean Uninstall

| Entry Point | Actions |
| --- | --- |
| **Settings → Model Persona** | Run the live model-ID match tester, toggle built-in roles, add version-specific rules, or edit Markdown personas inline |
| **Plugins → Plugin Details Card** | Shares the same live panel; changes take effect on the next turn without reloading DSH |
| **Local Overrides (`~/.dsh/personas/`)** | Drop or edit a `.md` file directly to override any bundled default; delete the file to fall back to the built-in persona |
| **Slash Command `/model-persona-clear`** | Deletes `~/.dsh/personas/rules.json` and restores default rules (user `.md` persona files are kept intact) |

> Resetting rules or uninstalling the plugin **never** deletes your personal `.md` files in `~/.dsh/personas/`.

## License

[MIT](LICENSE)
