# Tests

The flows that keep breaking, driven in a headless browser against the
real `index.html`: linking two entities, linking a collapsed group,
dragging, what survives a reload, overlap, and that creating never
deletes.

    npm install
    npx playwright install chromium
    npm test

`CHROMIUM=/path/to/chrome npm test` uses a browser already on the
machine instead. The run needs no network: vis-network is served from
`node_modules`.
