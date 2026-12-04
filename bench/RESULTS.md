# Fact-accuracy benchmark

Run 2026-12-04 on 26 public Devpost projects (`bench/projects.txt`). Preflight's collectors vs. independent tools: `gh api` (repository), `curl` (site), `yt-dlp` (video; when yt-dlp is refused, the YouTube player's own playability status). No model calls.

| Fact | Agree | Checked | Reference true / false |
| --- | --- | --- | --- |
| repo reachable | 26 | 26 | 23 / 3 |
| license present | 23 | 23 | 1 / 22 |
| video viewable | 24 | 24 | 23 / 1 |
| video length (s) | 21 | 21 | - |
| site answers 2xx | 7 | 7 | 4 / 3 |

## Disagreements

None.

## All rows

| Project | Fact | Preflight | Reference |
| --- | --- | --- | --- |
| code-insight | repo reachable | true | true |
| code-insight | license present | false | false |
| code-insight | video viewable | true | true |
| treetrash | repo reachable | true | true |
| treetrash | license present | false | false |
| treetrash | video viewable | true | true |
| treetrash | video length (s) | 21 | 21 |
| tumor-invasion-kinetics-gui | repo reachable | true | true |
| tumor-invasion-kinetics-gui | license present | false | false |
| tumor-invasion-kinetics-gui | video viewable | true | true |
| tumor-invasion-kinetics-gui | video length (s) | 68 | 68 |
| cyberdrive | repo reachable | true | true |
| cyberdrive | license present | false | false |
| cyberdrive | video viewable | true | true |
| horizonx | repo reachable | true | true |
| horizonx | license present | false | false |
| horizonx | video viewable | true | true |
| horizonx | video length (s) | 116 | 116 |
| portable-braille-cdq8v5 | repo reachable | true | true |
| portable-braille-cdq8v5 | license present | false | false |
| portable-braille-cdq8v5 | video viewable | true | true |
| portable-braille-cdq8v5 | video length (s) | 131 | 131 |
| mindcontrolpc-control-computer-with-brainwaves | repo reachable | true | true |
| mindcontrolpc-control-computer-with-brainwaves | license present | false | false |
| mindcontrolpc-control-computer-with-brainwaves | video viewable | true | true |
| mindcontrolpc-control-computer-with-brainwaves | video length (s) | 116 | 116 |
| project-avia-autonomous-vigilance-insights-for-aviation | repo reachable | true | true |
| project-avia-autonomous-vigilance-insights-for-aviation | license present | false | false |
| project-avia-autonomous-vigilance-insights-for-aviation | video viewable | true | true |
| project-avia-autonomous-vigilance-insights-for-aviation | video length (s) | 121 | 121 |
| wingnote | repo reachable | true | true |
| wingnote | license present | false | false |
| wingnote | site answers 2xx | false | false |
| wingnote | video viewable | true | true |
| wingnote | video length (s) | 118 | 118 |
| jarvis-mhfy78 | repo reachable | true | true |
| jarvis-mhfy78 | license present | false | false |
| jarvis-mhfy78 | video viewable | true | true |
| jarvis-mhfy78 | video length (s) | 119 | 119 |
| edith-bvh014 | repo reachable | false | false |
| the-anachronist | repo reachable | true | true |
| the-anachronist | license present | false | false |
| the-anachronist | site answers 2xx | false | false |
| the-anachronist | video viewable | true | true |
| the-anachronist | video length (s) | 97 | 97 |
| factchex | repo reachable | true | true |
| factchex | license present | true | true |
| factchex | video viewable | true | true |
| factchex | video length (s) | 69 | 69 |
| ecobite-qcujae | repo reachable | true | true |
| ecobite-qcujae | license present | false | false |
| ecobite-qcujae | site answers 2xx | true | true |
| ecobite-qcujae | video viewable | true | true |
| ecobite-qcujae | video length (s) | 127 | 127 |
| vigilante-xkf7s9 | repo reachable | true | true |
| vigilante-xkf7s9 | license present | false | false |
| vigilante-xkf7s9 | site answers 2xx | false | false |
| vigilante-xkf7s9 | video viewable | true | true |
| vigilante-xkf7s9 | video length (s) | 119 | 119 |
| pushpa-pyro-uav-system-for-high-risk-patrol-and-alerting | repo reachable | false | false |
| pushpa-pyro-uav-system-for-high-risk-patrol-and-alerting | site answers 2xx | true | true |
| pushpa-pyro-uav-system-for-high-risk-patrol-and-alerting | video viewable | true | true |
| pushpa-pyro-uav-system-for-high-risk-patrol-and-alerting | video length (s) | 124 | 124 |
| readable-ai-braille-printer | repo reachable | true | true |
| readable-ai-braille-printer | license present | false | false |
| readable-ai-braille-printer | video viewable | true | true |
| readable-ai-braille-printer | video length (s) | 229 | 229 |
| beef-xk5pif | repo reachable | true | true |
| beef-xk5pif | license present | false | false |
| beef-xk5pif | video viewable | true | true |
| beef-xk5pif | video length (s) | 142 | 142 |
| survivex | repo reachable | true | true |
| survivex | license present | false | false |
| survivex | video viewable | true | true |
| survivex | video length (s) | 67 | 67 |
| supernova-p1tum5 | repo reachable | true | true |
| supernova-p1tum5 | license present | false | false |
| supernova-p1tum5 | site answers 2xx | true | true |
| supernova-p1tum5 | video viewable | true | true |
| supernova-p1tum5 | video length (s) | 124 | 124 |
| lemon-7gn5hq | repo reachable | true | true |
| lemon-7gn5hq | license present | false | false |
| lemon-7gn5hq | site answers 2xx | true | true |
| lemon-7gn5hq | video viewable | true | true |
| lemon-7gn5hq | video length (s) | 115 | 115 |
| pulse-ai-0oafm5 | repo reachable | true | true |
| pulse-ai-0oafm5 | license present | false | false |
| pulse-ai-0oafm5 | video viewable | true | true |
| pulse-ai-0oafm5 | video length (s) | 113 | 113 |
| codefusion-v9eq2x | repo reachable | true | true |
| codefusion-v9eq2x | license present | false | false |
| codefusion-v9eq2x | video viewable | true | true |
| codefusion-v9eq2x | video length (s) | 127 | 127 |
| moodmap-ai | repo reachable | true | true |
| moodmap-ai | license present | false | false |
| moodmap-ai | video viewable | true | true |
| moodmap-ai | video length (s) | 114 | 114 |
| agentzero | repo reachable | true | true |
| agentzero | license present | false | false |
| opsshield-ai | repo reachable | false | false |
| opsshield-ai | video viewable | false | false |
