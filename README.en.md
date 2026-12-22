# Prompt Party

[Русский](README.md) · **English**

**Can you describe a snowman making pancakes without saying “snowman” or “pancakes”?**

When your turn starts, a surprise picture appears with five forbidden words. You have **35 seconds** (adjustable) to describe it aloud or in writing. AI draws what you describe. Half the fun is seeing the pictures side by side and finding out what it thought you meant. The closer the match, the more points you score.

- **In person**, take turns at one computer, with or without a host.
- **On Zoom or Kontur Talk**, the host shares the screen and selects the call app as the audio source. Players describe the pictures over the call, and the game picks up their voices directly from the app.

[Quick start](#quick-start) · [Scoreboard and scoring](#scoreboard-and-scoring) · [Model settings](#model-settings) · [Voice](#voice) · [Mac and Windows setup](docs/PLATFORMS.md#setup)

![Host dashboard showing the original, the generated image, forbidden words, timer and scores](docs/screenshots/panel-en.jpg)

## Quick start

Install [Node.js 22+](https://nodejs.org/) and Git on one computer. Node.js 24 is recommended. Tested on macOS. Windows x64 support is experimental.

```sh
git clone https://github.com/Baltimor27/prompt-party.git
cd prompt-party
node --use-bundled-ca server.mjs
```

Open [localhost:4173](http://localhost:4173), switch **RU → EN**, and try **Demo round**. No account or microphone is needed for the demo.

## Scoreboard and scoring

Each player takes one turn per round. After a turn, select **Scoreboard** to show the updated standings. The game keeps score automatically.

![Six players after three rounds. Mia leads with 261 points and Alex has 255](docs/screenshots/scoreboard-en.jpg)

**Why did Mia beat Alex?** Alex scored 94% similarity on the first turn but used one forbidden word. That cost 15 points, leaving **79**. Alex finished with 255 points. Mia earned 261 without any penalties.

| Column | How it works |
| --- | --- |
| Turn | Up to 100 points for similarity. Scene counts for 60%, layout 25% and appearance 15%. |
| Forbidden words | Lose 15 points per distinct word per turn. Repeats count once. Scores never drop below zero. By default, saying all five scores zero. |
| Rank | Total points after penalties. Tied players share a place. Average similarity is shown for comparison. |

Select **Show results** for the podium and awards. Save a **PNG** for the group chat or a **CSV** to review individual turns.

![Final podium and tournament awards](docs/screenshots/finale-en.jpg)

## Model settings

| Mode | Wait after speaking | Estimated cost for 30 turns |
| --- | ---: | ---: |
| OpenRouter · DeepSeek Flash → Flare → Terra | ~20 s | ~$1.20 |
| DeepSeek Flash → Flare → Codex judge | ~32 s | ~$1 + ChatGPT usage |
| Codex for all three stages | 90–120 s | ChatGPT plan usage |

Estimates use timings from Russian-language trials. Six players completed three rounds with about 25 minutes between the first and last scores. OpenRouter cost about $0.90 for 23 results that day, including retries and practice.

| ChatGPT subscription | OpenRouter |
| --- | --- |
| Run `node setup.mjs --install --codex`, then `codex login`. | Select OpenRouter for all three stages and enter [one API key](https://openrouter.ai/settings/keys). No Codex login needed. |
| ![Codex settings](docs/screenshots/chatgpt-en.jpg) | ![OpenRouter settings](docs/screenshots/models-en.jpg) |

## Voice

Run `node setup.mjs` to check existing tools. For voice, choose one command below. Setup reuses installed tools and downloads multilingual Large v3 (3.1 GB) only if a model is missing.

| Audio source | Install missing tools |
| --- | --- |
| Microphone | `node setup.mjs --install --voice` |
| Call app | `node setup.mjs --install --app-audio` |

Restart the server and choose **Settings → Audio source**. Local Whisper transcribes audio. Cloud providers receive text and images. For app capture on Mac, use macOS 26 and Xcode. See [platform requirements](docs/PLATFORMS.md#setup).

| Hosting a tournament | Example card |
| --- | --- |
| ![Settings for players, timer and card language](docs/screenshots/game-en.jpg) | ![Snowman in the kitchen](assets/snowman.jpg) |
| Add one player per line and choose the timer and rounds. **Card and speech language** can differ from the interface. | Try describing this without saying **snowman**, **kitchen**, **pancakes**, **frying pan** or **carrot**. |

Use one browser tab per tournament. To move it to another computer, keep both the JSON backup and the `history/` folder.
