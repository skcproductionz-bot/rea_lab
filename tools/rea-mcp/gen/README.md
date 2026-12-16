# AI generation (rough passes)

`rea gen`, the `rea_generate` MCP tool and the batch step `generate` make quick, rough assets with paid AI services: a concept picture, a blockout 3D model, an animatic clip, scratch voice, temp music or a sound effect.

**The rule:** paid AI is only for rough passes, such as blocking, base meshes, rigs and a quick look at an idea. Detailing, design and every art pass happen on your Mac, in Kiln, Lathe, Strobe and Grain, with free open-source assets (for example CC0 materials and HDRIs from Poly Haven and ambientCG) and the tools connected to Claude. So every model defaults to its cheapest, fastest settings.

## Spending guard

- **Monthly cap: $25.** A job that would take this month's spend past the cap is refused before anything is sent.
- **Ask above $2.** A job estimated at more than $2 stops with `needsApproval` and its price. Claude has to ask you, and only re-runs it with `confirm: true` (or `--yes` on the command line) after you say yes.
- Every job is written to `~/.rea/gen/ledger.jsonl` before it starts and updated when it ends. A failed job counts as $0. `npm run rea -- gen budget` shows this month's total.
- To change the limits, edit `~/.rea/gen/config.json`: `{ "monthlyCapUsd": 25, "askAboveUsd": 2 }`.
- Prices are estimates from each service's published price list (December 2026). Check the real charges on each service's billing page now and then.
- Meshy and the ElevenLabs free plan spend the plan's own credits, not dollars. Those jobs report `planCredits` and don't count toward the dollar cap.

## Set up a service (once)

Keys go in your macOS Keychain (service `rea-gen`), never in the repo:

```sh
npm run rea -- gen key fal           # paste the key, then press Return (the key isn't shown)
npm run rea -- gen key huggingface   # a fine-grained token with "Make calls to Inference Providers"
npm run rea -- gen key elevenlabs
npm run rea -- gen key meshy         # needs a Meshy Pro plan: free accounts can't make API keys
npm run rea -- gen forget fal        # removes a key
```

An environment variable works too, and wins over the Keychain: `FAL_KEY`, `HF_TOKEN`, `ELEVENLABS_API_KEY`, `MESHY_API_KEY`.

## What it can make

| Model | Makes | Service | Price |
| --- | --- | --- | --- |
| `image.flux` (default image) | A picture (FLUX.1 schnell) | fal.ai | $0.003 per megapixel (about $0.003 an image) |
| `image.flux-hf` | The same, billed by Hugging Face | Hugging Face | Same price, from HF credit |
| `model.trellis` (default model) | A rough textured GLB, from a picture or a prompt | fal.ai | $0.02 (+$0.003 for the picture when you give a prompt) |
| `model.hunyuan` | A cleaner GLB from a prompt (Hunyuan3D 3.1 Pro) | fal.ai | About $0.38 |
| `model.meshy` | An untextured base mesh (`textured: true` for colour) | Meshy (Pro plan) | 20 plan credits (30 textured) |
| `model.meshy-rig` | An auto-rig for a humanoid Meshy model | Meshy (Pro plan) | 5 plan credits |
| `video.kling` (default video) | A 5 or 10 s clip from a prompt | fal.ai | $0.35 for 5 s, $0.70 for 10 s |
| `video.kling-image` | A still picture animated into a clip | fal.ai | $0.35 for 5 s, $0.70 for 10 s |
| `speech.eleven` (default speech) | A scratch voice-over | ElevenLabs | Free plan: 10,000 characters a month |
| `music.eleven` | A temp music track, 3 to 300 s | ElevenLabs | Free plan minutes |
| `sfx.eleven` | A sound effect, 0.5 to 30 s | ElevenLabs | Free plan credits |
| `speech.kokoro-hf` | A scratch voice-over with the open Kokoro model | Hugging Face | A fraction of a cent |

When you name only a kind, the first model in that row's family with a key is used: `image` tries fal.ai, then Hugging Face.

## Use it

```sh
npm run rea -- gen models                                    # what's ready, and prices
npm run rea -- gen image "a stone well, concept art" --set size=wide
npm run rea -- gen model "a wooden barrel" --estimate          # price only
npm run rea -- gen model --image ~/Desktop/front.png
npm run rea -- gen video "fog rolling over hills" --set seconds=5
npm run rea -- gen music "calm piano, 90 bpm" --set seconds=30
```

Files go to `~/REA/Generated/<date>/` unless you pass `--out`. They're downloaded straight away, because Meshy deletes results after 3 days and fal links expire.

**From Claude:** ask in words, for example "rough out a lighthouse model and a temp track, then put the concept and the music in Grain". Claude uses `rea_gen_models` and `rea_generate`, and can import the files into Grain with `importInto: "grain"`.

**In a batch job**, a `generate` step saves its first file into a variable for later steps. See `examples/gen-blockout.json`, which makes a concept, a blockout model and temp music, then builds a rough cut in Grain:

```json
{ "generate": { "kind": "image", "prompt": "${idea}, concept art" }, "as": "concept" }
```

## How it works

`index.js` picks the model and asks `budget.js` whether the job may run. If it may, the job goes in the ledger and the model's runner in `providers.js` makes the calls:

- **fal.ai:** submit to its queue, poll until it's done, then fetch the result.
- **Hugging Face:** the same fal calls through `router.huggingface.co`, with your HF token.
- **Meshy:** create a v2 task and poll it.
- **ElevenLabs:** a single request that returns the audio.

The result files are downloaded, and the ledger entry is closed with the cost.

`models.js` holds the list of models and their prices. Adding a model means one entry there.

`test/gen.test.js` checks the guard, the keys and every service's calls against a stand-in network, so the tests never spend money. Nothing here has been run against the real services yet, because there were no keys when it was written. The first real job of each service is its first live test.
