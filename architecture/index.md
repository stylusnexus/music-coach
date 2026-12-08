# Music Coach architecture

Music Coach runs a local Python server and opens a browser-based practice room
in Chrome on macOS. It uses the Python standard library and plain browser
JavaScript. There is no bundler or build step for the web app.

| Part | Responsibility |
| --- | --- |
| [Mac launcher](../packaging/launcher.applescript) | Finds Python, starts the local server, and opens Chrome. |
| [Local server](../server.py) | Serves the app on loopback, saves progress and sketches, scans local gear, and calls the chosen coach service when requested. |
| [Practice room](../web/app.js) | Renders lessons and handles studio controls, keyboard input, and lesson progress. |
| [Lessons and audio](../web/lessons.js) | Defines lesson steps, gear-aware text, and progress checks. The [audio engine](../web/audio.js) plays sounds in the browser. |
| [Packaging](../packaging/build.sh) | Bundles the server and browser assets into a Mac app. The release workflow signs, notarizes, and publishes the ZIPs. |
| [Public website](../docs/index.html) | Static GitHub Pages site served from `docs/`. |

The server binds to `127.0.0.1` and checks request hosts and origins. User data
lives outside the packaged app. The built-in lesson and scoring paths work
without an external model. If a user chooses a coach service, requests can
include the question, lesson context, and gear names. The app does not send
the user's recordings, sketches, or sample files to the coach.

See [agent instructions](../AGENTS.md) for the local test setup and release
workflow, and [the README](../README.md) for installation and model setup.
