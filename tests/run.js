/**
 * The flows that keep breaking, checked against the real index.html.
 *
 *   cd tests && npm install && npm test
 *
 * It serves a copy of the app, drives it in a headless browser the way a
 * person does, and fails loudly. vis-network is served from node_modules
 * when it is there, so the run needs no network.
 */

const { chromium } = require('playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');

const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.PORT || 8700);
const ICON_PORT = PORT + 1;

let passed = 0;
let failed = 0;

function check(name, got, want) {
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (ok) { passed++; console.log('  ok   ' + name); }
    else { failed++; console.log('  FAIL ' + name + '\n         got  ' + JSON.stringify(got) + '\n         want ' + JSON.stringify(want)); }
}

function serve(directory) {
    const types = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json' };
    const server = http.createServer((request, response) => {
        const file = path.join(directory, decodeURIComponent(request.url.split('?')[0]));
        fs.readFile(file, (err, body) => {
            if (err) { response.writeHead(404); response.end(); return; }
            response.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream' });
            response.end(body);
        });
    });
    return new Promise(resolve => server.listen(PORT, '127.0.0.1', () => resolve(server)));
}

/**
 * A second origin, standing in for the favicon host the app fetches from.
 * Drawing its image taints the graph canvas for good, which is what used
 * to block the PNG export. /open is served to scripts as well, the way a
 * site that sets CORS does; /closed is not, like one that does not.
 */
function serveIcons() {
    const icon = Buffer.from(
        '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64">' +
        '<rect width="64" height="64" fill="#00E5FF"/></svg>');
    const server = http.createServer((request, response) => {
        const headers = { 'Content-Type': 'image/svg+xml' };
        if (request.url.indexOf('/open/') === 0) headers['Access-Control-Allow-Origin'] = '*';
        response.writeHead(200, headers);
        response.end(icon);
    });
    return new Promise(resolve => server.listen(ICON_PORT, '127.0.0.1', () => resolve(server)));
}

function stage() {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'graphosint-tests-'));
    let page = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

    const bundled = path.join(__dirname, 'node_modules', 'vis-network', 'standalone', 'umd', 'vis-network.min.js');
    if (fs.existsSync(bundled)) {
        fs.copyFileSync(bundled, path.join(directory, 'vis-network.min.js'));
        page = page.replace(/<script src="https:\/\/unpkg\.com\/vis-network[^>]*><\/script>/,
                            '<script src="vis-network.min.js"></script>');
    }
    fs.writeFileSync(path.join(directory, 'index.html'), page);
    return directory;
}

/** Where an entity is on screen, in page coordinates. */
async function spotOf(page, id) {
    return page.evaluate((id) => {
        const box = document.getElementById('mynetwork').getBoundingClientRect();
        const point = network.canvasToDOM(network.getPositions([id])[id]);
        return { x: Math.round(box.left + point.x), y: Math.round(box.top + point.y) };
    }, id);
}

async function clickEntity(page, id) {
    const spot = await spotOf(page, id);
    const view = page.viewportSize();
    if (spot.x < 0 || spot.y < 0 || spot.x > view.width || spot.y > view.height) {
        throw new Error('"' + id + '" is off screen at ' + JSON.stringify(spot) + ': the test cannot click it');
    }
    await page.mouse.click(spot.x, spot.y);
    await page.waitForTimeout(250);
}

async function freshPage(browser, build) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.errors = [];
    page.on('pageerror', e => page.errors.push('pageerror: ' + e.message));
    page.on('console', m => {
        // icon.horse favicons are fetched per platform and may be blocked.
        if (m.type() === 'error' && !/icon\.horse|ERR_|favicon/.test(m.text())) page.errors.push(m.text());
    });
    await page.goto(`http://127.0.0.1:${PORT}/index.html`);
    await page.evaluate(async () => { localStorage.clear(); await clearSession(); });
    await page.reload();
    await page.waitForTimeout(500);
    if (build) {
        await page.evaluate(async (build) => {
            const make = (id, type, value, platform) => {
                const data = buildNodeData(type, value, platform || '', null);
                data.id = id; data.tags = []; data.photos = [];
                nodes.add(data);
            };
            eval(build);
            await new Promise(r => setTimeout(r, 4000));
            // Everything on screen, so a test can click what it means to.
            network.fit();
            await new Promise(r => setTimeout(r, 600));
        }, build);
    }
    return page;
}

const SUBJECT = `
    make('a1', 'person', 'Camille Berthier');
    make('a2', 'email', 'camille@example.com');
`;
const WITH_GROUP = SUBJECT + `
    make('u1', 'id', 'kamiberth', 'x.com');
    make('u2', 'id', 'kamiberth', 'github.com');
    make('u3', 'id', 'kamiberth', 'reddit.com');
    for (let i = 0; i < 13; i++) make('s' + i, 'server', 'host-' + i + '.example.com');
`;

async function main() {
    const directory = stage();
    const server = await serve(directory);
    const iconHost = await serveIcons();
    // CHROMIUM points the run at a browser that is already on the machine,
    // for a sandbox where playwright cannot download one.
    const browser = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});

    try {
        console.log('linking two entities');
        {
            const page = await freshPage(browser, SUBJECT);
            await page.click('#btn-link');
            check('link mode engages', await page.evaluate(() => linkMode), true);
            await clickEntity(page, 'a1');
            check('the first click picks a source', await page.evaluate(() => linkFrom), 'a1');
            await clickEntity(page, 'a2');
            check('the second click makes the link', await page.evaluate(() => edges.get().map(e => e.from + '->' + e.to)), ['a1->a2']);
            check('and the mode ends', await page.evaluate(() => linkMode), false);

            await page.click('#btn-link');
            await clickEntity(page, 'a1');
            await clickEntity(page, 'a2');
            check('the same pair is not linked twice', await page.evaluate(() => edges.length), 1);

            await page.click('#btn-link');
            await page.keyboard.press('Escape');
            check('escape leaves the mode', await page.evaluate(() => linkMode), false);
            check('no errors', page.errors, []);
            await page.close();
        }

        console.log('linking a collapsed group');
        {
            const page = await freshPage(browser, WITH_GROUP);
            check('the handles are grouped', await page.evaluate(() => usernameClusterIds.length), 1);
            await page.click('#btn-link');
            await clickEntity(page, 'usernames:kamiberth');
            await clickEntity(page, 'a1');
            await page.waitForTimeout(600);
            check('every account behind the group is linked', await page.evaluate(() => edges.get().map(e => e.to).sort()), ['a1', 'a1', 'a1']);
            check('the group stays collapsed', await page.evaluate(() => network.isCluster('usernames:kamiberth')), true);

            const expanded = await page.evaluate(async () => {
                toggleUsernameGrouping();
                await new Promise(r => setTimeout(r, 1200));
                return { edges: edges.length, visible: Object.keys(network.getPositions()).length, nodes: nodes.length };
            });
            check('expanding keeps the links', expanded.edges, 3);
            check('expanding shows every entity', expanded.visible, expanded.nodes);
            check('no errors', page.errors, []);
            await page.close();
        }

        console.log('dragging and hovering');
        {
            const page = await freshPage(browser, SUBJECT);
            await page.evaluate(() => edges.add({ id: 'e1', from: 'a1', to: 'a2', label: 'USES' }));
            await page.waitForTimeout(3600);

            const before = await page.evaluate(() => network.getPositions());
            const spot = await spotOf(page, 'a1');
            await page.mouse.move(spot.x, spot.y);
            await page.waitForTimeout(700);
            const hovered = await page.evaluate((before) => {
                const now = network.getPositions();
                return Math.max(...Object.keys(before).map(id => Math.hypot(now[id].x - before[id].x, now[id].y - before[id].y)));
            }, before);
            check('hovering moves nothing', Math.round(hovered), 0);

            await page.mouse.down();
            await page.mouse.move(spot.x + 260, spot.y + 160, { steps: 20 });
            await page.mouse.up();
            await page.waitForTimeout(3600);
            const dragged = await page.evaluate((before) => {
                const now = network.getPositions();
                const moved = (id) => Math.hypot(now[id].x - before[id].x, now[id].y - before[id].y);
                return { subject: Math.round(moved('a1')), neighbour: Math.round(moved('a2')) };
            }, before);
            check('dragging moves what is dragged', dragged.subject > 100, true);
            check('and its neighbour follows', dragged.neighbour > 5, true);
            check('no errors', page.errors, []);
            await page.close();
        }

        console.log('what survives a reload');
        {
            const page = await freshPage(browser, SUBJECT);
            await page.evaluate(async () => {
                edges.add({ id: 'e1', from: 'a1', to: 'a2', label: 'USES' });
                // a photo the size the app stores, several times over the
                // five megabytes local storage used to allow
                const canvas = document.createElement('canvas');
                canvas.width = canvas.height = 900;
                const ctx = canvas.getContext('2d');
                const pixels = ctx.createImageData(900, 900);
                for (let i = 0; i < pixels.data.length; i += 4) {
                    pixels.data[i] = Math.random() * 255; pixels.data[i + 1] = Math.random() * 255;
                    pixels.data[i + 2] = Math.random() * 255; pixels.data[i + 3] = 255;
                }
                ctx.putImageData(pixels, 0, 0);
                const photo = canvas.toDataURL('image/jpeg', 0.9);
                const node = nodes.get('a1');
                node.photos = Array.from({ length: 8 }, (_, i) => ({ id: 'p' + i, dataUrl: photo }));
                nodes.update(node);
                await new Promise(r => setTimeout(r, 4000));
            });
            const before = await page.evaluate(() => ({ nodes: nodes.length, edges: edges.length, positions: network.getPositions() }));

            await page.reload();
            await page.waitForTimeout(4000);
            const after = await page.evaluate((before) => {
                const now = network.getPositions();
                const drift = Math.max(...Object.keys(before.positions).map(id =>
                    now[id] ? Math.hypot(now[id].x - before.positions[id].x, now[id].y - before.positions[id].y) : 9999));
                return { nodes: nodes.length, edges: edges.length, photos: (nodes.get('a1') || {}).photos.length, drift: Math.round(drift) };
            }, before);
            check('entities come back', after.nodes, before.nodes);
            check('links come back', after.edges, before.edges);
            check('photos come back', after.photos, 8);
            check('and so do the positions', after.drift < 5, true);
            check('no errors', page.errors, []);
            await page.close();
        }

        console.log('nothing sits on top of anything else');
        {
            const page = await freshPage(browser, null);
            const closest = await page.evaluate(async () => {
                for (let i = 0; i < 14; i++) {
                    const data = buildNodeData('note', 'note-' + i, '', null);
                    data.id = 'n' + i; data.x = 0; data.y = 0; data.physics = false; data.tags = []; data.photos = [];
                    nodes.add(data);
                }
                await new Promise(r => setTimeout(r, 4000));
                const at = network.getPositions();
                const ids = Object.keys(at);
                let nearest = Infinity;
                for (let i = 0; i < ids.length; i++)
                    for (let j = i + 1; j < ids.length; j++)
                        nearest = Math.min(nearest, Math.hypot(at[ids[i]].x - at[ids[j]].x, at[ids[i]].y - at[ids[j]].y));
                return Math.round(nearest);
            });
            check('entities created on one point are pushed apart', closest >= 150, true);
            check('no errors', page.errors, []);
            await page.close();
        }

        console.log('a damaged case');
        {
            const page = await freshPage(browser, WITH_GROUP);
            // Dragging a collapsed group must not write it into the data:
            // such a row has no details, and vis refuses it on the way back
            // in, taking the links with it.
            const before = await page.evaluate(() => nodes.length);
            const spot = await spotOf(page, 'usernames:kamiberth');
            await page.mouse.move(spot.x, spot.y);
            await page.mouse.down();
            await page.mouse.move(spot.x + 140, spot.y + 90, { steps: 12 });
            await page.mouse.up();
            await page.waitForTimeout(3600);
            check('dragging a group adds nothing to the data', await page.evaluate(() => nodes.length), before);
            check('and leaves no row without details', await page.evaluate(() => nodes.get().filter(n => !n.details).length), 0);

            // A case already holding such a row, or an entity with no icon,
            // still loads, links included.
            const loaded = await page.evaluate(async () => {
                const said = [];
                const real = window.showToast;
                window.showToast = function(m, k) { said.push((k || '') + ': ' + m); return real.apply(this, arguments); };
                let thrown = null;
                try {
                    importNativeGraph({
                        nodes: [
                            { id: 'usernames:ghost', shape: 'image', x: 0, y: 0 },
                            { id: 'x1', label: 'No icon here', details: { TypeKey: 'person', 'Raw Data': 'No icon here', Classification: 'IDENTITY' } },
                            { id: 'x2', label: 'Also none', details: { TypeKey: 'email', 'Raw Data': 'none@example.com', Classification: 'EMAIL ADDRESS' } }
                        ],
                        edges: [{ id: 'x-edge', from: 'x1', to: 'x2', label: 'USES' }]
                    });
                } catch (e) { thrown = e.name + ': ' + e.message; }
                await new Promise(r => setTimeout(r, 1500));
                return { thrown, said, nodes: nodes.length, edges: edges.length };
            });
            check('a case holding a group row still loads', loaded.thrown, null);
            check('its entities come in', loaded.nodes, before + 2);
            check('its link comes in', loaded.edges, 1);
            check('and the unusable row is reported, not hidden', /1 unusable/.test(loaded.said.join(' ')), true);

            await page.reload();
            await page.waitForTimeout(4000);
            check('and a refresh keeps the link', await page.evaluate(() => edges.length), 1);
            check('no errors', page.errors, []);
            await page.close();
        }

        console.log('the examples shipped with the app');
        {
            const page = await freshPage(browser, null);
            const fixture = fs.readFileSync(path.join(ROOT, 'examples', 'person-case.json'), 'utf8');
            const loaded = await page.evaluate(async (text) => {
                importCaseExport(JSON.parse(text));
                await new Promise(r => setTimeout(r, 5000));
                const phone = nodes.get().find(n => n.details.TypeKey === 'phone' && n.details.Operator);
                const mail = nodes.get().find(n => n.details.TypeKey === 'email' && sitesOf(n.details).length === 3);
                const school = nodes.get().find(n => n.details.TypeKey === 'school');
                const focus = mainFocusNode();
                const badge = x => {
                    const found = x && decodeURIComponent(x.image).match(/>(\d+\+?)<\/text>/);
                    return found ? found[1] : null;
                };
                return {
                    nodes: nodes.length,
                    edges: edges.length,
                    focus: focus && focus.label,
                    operator: phone && phone.details.Operator,
                    phoneBadge: badge(phone),
                    mailBadge: badge(mail),
                    schoolYears: school && (school.details.From + '-' + school.details.To),
                    others: nodes.get().filter(n => n.details.TypeKey === 'other').length,
                    icons: nodes.get().filter(n => n.details.Icon).length,
                    grouped: usernameClusterIds.length
                };
            }, fixture);
            check('the person example loads whole', [loaded.nodes, loaded.edges], [28, 29]);
            check('it names who the case is about', loaded.focus, 'Camille Berthier');
            check('its number carries an operator', loaded.operator, 'Orange');
            check('and wears the apps it signed up for', loaded.phoneBadge, '3');
            check('its address wears its sites', loaded.mailBadge, '3');
            check('its school carries both years', loaded.schoolYears, '2006-2009');
            check('it covers the Other kind', loaded.others, 3);
            check('each with its own icon', loaded.icons, 3);
            check('and its handles group', loaded.grouped, 1);
            check('no errors', page.errors, []);
            await page.close();

            const company = await freshPage(browser, null);
            const corporate = fs.readFileSync(path.join(ROOT, 'examples', 'company-case.json'), 'utf8');
            const built = await company.evaluate(async (text) => {
                importCaseExport(JSON.parse(text));
                await new Promise(r => setTimeout(r, 5000));
                return { nodes: nodes.length, edges: edges.length };
            }, corporate);
            check('the company example loads too', built.nodes > 30, true);
            check('with its links', built.edges > 20, true);
            check('no errors', company.errors, []);
            await company.close();
        }

        console.log('who the case is about');
        {
            const page = await freshPage(browser, null);
            const first = await page.evaluate(async () => {
                openNodeModalAtPos();
                document.getElementById('nodeType').value = 'person';
                syncTypeFields();
                const offered = readField('nodeMainFocus');
                const relationRow = document.getElementById('relation-row').style.display;
                document.getElementById('nodeValue').value = 'Camille Berthier';
                document.getElementById('nodeDob').value = '14/03/1991';
                saveNewNode();
                await new Promise(r => setTimeout(r, 1000));
                const node = mainFocusNode();
                return { offered, relationRow, focus: node && node.label, size: node && node.size };
            });
            check('the first identity is offered as the main focus', first.offered, 'Yes');
            check('with nothing to relate it to yet', first.relationRow, 'none');
            check('it carries the case', first.focus, 'Camille Berthier');
            check('and is drawn larger', first.size > 24, true);

            const second = await page.evaluate(async () => {
                openNodeModalAtPos();
                document.getElementById('nodeType').value = 'person';
                syncTypeFields();
                const defaulted = readField('nodeMainFocus');
                const shown = document.getElementById('relation-row').style.display;
                const named = /Camille Berthier/.test(document.getElementById('relationLabel').textContent);
                const inherited = document.getElementById('nodeDob').value;
                document.getElementById('nodeValue').value = 'Jean Berthier';
                document.getElementById('nodeRelation').value = 'Father';
                saveNewNode();
                await new Promise(r => setTimeout(r, 1200));
                const edge = edges.get()[0];
                return { defaulted, shown, named, inherited, edgeLabel: edge && edge.label,
                         edges: edges.length, from: edge && nodes.get(edge.from).label, to: edge && nodes.get(edge.to).label };
            });
            check('the next one is not the focus by default', second.defaulted, '');
            check('it is offered a relation to the focus', second.shown, 'block');
            check('named after the focus', second.named, true);
            check('and starts from empty fields', second.inherited, '');
            check('the relation becomes a link', second.edgeLabel, 'FATHER');
            check('pointing from the relative to the focus', [second.from, second.to], ['Jean Berthier', 'Camille Berthier']);

            const moved = await page.evaluate(async () => {
                const jean = nodes.get().find(n => n.label === 'Jean Berthier');
                editNode(jean.id);
                await new Promise(r => setTimeout(r, 300));
                writeField('nodeMainFocus', 'Yes');
                syncRelationRow();
                const hidden = document.getElementById('relation-row').style.display;
                saveNewNode();
                await new Promise(r => setTimeout(r, 1000));
                return { hidden, holders: nodes.get().filter(n => isMainFocus(n.details)).map(n => n.label),
                         sizes: nodes.get().map(n => n.size).sort() };
            });
            check('the focus itself is offered no relation to itself', moved.hidden, 'none');
            check('only one identity carries the case', moved.holders, ['Jean Berthier']);
            check('and the one handing it over shrinks back', moved.sizes, [24, 36]);

            await page.reload();
            await page.waitForTimeout(4000);
            check('a refresh keeps who the case is about', await page.evaluate(() => {
                const node = mainFocusNode();
                return node && node.label + ':' + node.size;
            }), 'Jean Berthier:36');
            check('no errors', page.errors, []);
            await page.close();
        }

        console.log('counts worn on the icon');
        {
            // Grouping only kicks in past a graph size, so this starts from
            // the fixture that has one.
            const page = await freshPage(browser, WITH_GROUP);
            const worn = await page.evaluate(async () => {
                const mk = (id, t, v, extra) => { const d = buildNodeData(t, v, '', extra); d.id = id; d.tags = []; d.photos = []; nodes.add(d); };
                mk('m1', 'email', 'one@example.com', null);
                mk('m3', 'email', 'three@example.com', { "Registered On": [
                    { site: 'x.com', link: '' }, { site: 'github.com', link: '' }, { site: 'spotify.com', link: '' }] });
                await new Promise(r => setTimeout(r, 4000));
                const countOn = id => {
                    const found = decodeURIComponent(nodes.get(id) ? nodes.get(id).image : '').match(/>(\d+\+?)<\/text>/);
                    return found ? found[1] : null;
                };
                const cluster = network.body.nodes['usernames:kamiberth'];
                const clusterBadge = cluster ? decodeURIComponent(cluster.options.image).match(/>(\d+\+?)<\/text>/) : null;
                return {
                    none: countOn('m1'),
                    three: countOn('m3'),
                    clusterBadge: clusterBadge && clusterBadge[1],
                    clusterLabel: cluster && cluster.options.label
                };
            });
            check('an address registered nowhere wears nothing', worn.none, null);
            check('one registered on three sites wears 3', worn.three, '3');
            check('a collapsed handle wears how many accounts', worn.clusterBadge, '3');
            check('and no longer spells the count in its label', worn.clusterLabel, 'kamiberth');
            // A badge hung over the corner came back clipped by the edge of
            // the drawing, so it is measured on the rendered icon.
            const drawn = await page.evaluate(async () => {
                const url = createIconUrl(ENTITY_CONFIG.email.path, ENTITY_CONFIG.email.color, 2);
                return await new Promise(resolve => {
                    const img = new Image();
                    img.onload = () => {
                        const canvas = document.createElement('canvas');
                        canvas.width = canvas.height = img.width;
                        const ctx = canvas.getContext('2d');
                        ctx.drawImage(img, 0, 0);
                        const data = ctx.getImageData(0, 0, img.width, img.height).data;
                        const isBadge = i => data[i] > 180 && data[i + 1] < 90 && data[i + 2] < 90;
                        let painted = 0;
                        for (let i = 0; i < data.length; i += 4) if (isBadge(i)) painted++;
                        const corner = (img.width - 1) * 4;
                        resolve({ painted, cornerIsBadge: isBadge(corner) });
                    };
                    img.src = url;
                });
            });
            check('the badge is drawn', drawn.painted > 100, true);
            check('and is not clipped by the edge of the icon', drawn.cornerIsBadge, false);

            check('the press icon is on offer', await page.evaluate(() => OTHER_ICONS.some(i => i.key === 'press')), true);
            check('and the card icon', await page.evaluate(() => OTHER_ICONS.some(i => i.key === 'card')), true);

            // A number signs up for apps the way an address does.
            const number = await page.evaluate(async () => {
                openNodeModalAtPos();
                document.getElementById('nodeType').value = 'phone';
                syncTypeFields();
                const offered = document.getElementById('sites-group').style.display;
                document.getElementById('nodeValue').value = '+33 6 12 34 56 78';
                document.getElementById('nodeOperator').value = 'Orange';
                ['whatsapp.com', 'telegram.org', 'signal.org'].forEach(site => {
                    document.getElementById('nodeSite').value = site;
                    addSiteFromInputs();
                });
                saveNewNode();
                await new Promise(r => setTimeout(r, 1200));
                const node = nodes.get().find(n => n.details.TypeKey === 'phone');
                openSidebarFor(node.id);
                const badge = decodeURIComponent(node.image).match(/>(\d+\+?)<\/text>/);
                const panelText = document.getElementById('sidebar-content').textContent;
                return {
                    offered: offered,
                    sites: sitesOf(node.details).length,
                    badge: badge && badge[1],
                    operator: node.details.Operator,
                    panelOperator: /Orange/.test(panelText),
                    panel: /Registered on \(3\)/.test(panelText)
                };
            });
            check('the phone form offers a site list', number.offered, 'block');
            check('and keeps its operator', number.operator, 'Orange');
            check('which the panel shows', number.panelOperator, true);
            check('its sites are kept', number.sites, 3);
            check('it wears the count straight away', number.badge, '3');
            check('and the panel lists them', number.panel, true);
            check('no errors', page.errors, []);
            await page.close();
        }

        console.log('sorting by category');
        {
            const page = await freshPage(browser, `
                make('p1', 'person', 'Camille Berthier');
                ['a@example.com','b@example.com','c@example.com','d@example.com'].forEach((v, i) => make('m' + i, 'email', v));
                ['12 rue des Lilas','4 avenue Carnot'].forEach((v, i) => make('ad' + i, 'address', v));
                ['srv1.example.com','srv2.example.com','srv3.example.com'].forEach((v, i) => make('s' + i, 'server', v));
                ['Seen at the market','Car seen twice'].forEach((v, i) => make('n' + i, 'note', v));
            `);
            const sorted = await page.evaluate(async () => {
                arrangeByType();
                await new Promise(r => setTimeout(r, 2500));
                const at = network.getPositions();
                const boxes = {};
                nodes.get().forEach(n => {
                    const key = n.details.TypeKey;
                    const p = at[n.id];
                    if (!p) return;
                    const box = boxes[key] = boxes[key] || { x1: p.x, x2: p.x, y1: p.y, y2: p.y };
                    box.x1 = Math.min(box.x1, p.x); box.x2 = Math.max(box.x2, p.x);
                    box.y1 = Math.min(box.y1, p.y); box.y2 = Math.max(box.y2, p.y);
                });
                // No kind's block may reach into another's.
                const keys = Object.keys(boxes);
                let overlaps = 0;
                for (let i = 0; i < keys.length; i++) for (let j = i + 1; j < keys.length; j++) {
                    const a = boxes[keys[i]], b = boxes[keys[j]];
                    if (a.x1 <= b.x2 && b.x1 <= a.x2 && a.y1 <= b.y2 && b.y1 <= a.y2) overlaps++;
                }
                const ids = Object.keys(at);
                let nearest = Infinity;
                for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++)
                    nearest = Math.min(nearest, Math.hypot(at[ids[i]].x - at[ids[j]].x, at[ids[i]].y - at[ids[j]].y));
                return { kinds: keys.length, overlaps, nearest: Math.round(nearest), labelled: (typeBands || []).length };
            });
            check('every kind is there', sorted.kinds, 5);
            check('no kind reaches into another', sorted.overlaps, 0);
            check('and nothing is on top of anything', sorted.nearest >= 150, true);
            check('each block says what it holds', sorted.labelled, 5);
            check('no errors', page.errors, []);
            await page.close();
        }

        console.log('the delete key');
        {
            const page = await freshPage(browser, SUBJECT);
            await page.evaluate(() => edges.add({ id: 'e1', from: 'a1', to: 'a2', label: 'USES' }));
            await page.waitForTimeout(3600);

            await page.evaluate(() => { window.confirm = () => true; });
            await clickEntity(page, 'a2');
            await page.keyboard.press('Delete');
            await page.waitForTimeout(400);
            check('Delete removes the selected entity', await page.evaluate(() => nodes.length), 1);
            check('and the link that hung off it', await page.evaluate(() => edges.length), 0);
            check('undo puts it back', await page.evaluate(async () => { undo(); await new Promise(r => setTimeout(r, 600)); return nodes.length; }), 2);

            // A group stands for the accounts behind it.
            const grouped = await freshPage(browser, WITH_GROUP);
            await grouped.evaluate(() => { window.confirm = () => true; });
            const before = await grouped.evaluate(() => nodes.length);
            await clickEntity(grouped, 'usernames:kamiberth');
            await grouped.keyboard.press('Delete');
            await grouped.waitForTimeout(600);
            check('Delete on a group removes the accounts behind it', await grouped.evaluate(() => nodes.length), before - 3);
            check('and leaves no row without details', await grouped.evaluate(() => nodes.get().filter(n => !n.details).length), 0);
            check('no errors', page.errors.concat(grouped.errors), []);
            await page.close();
            await grouped.close();
        }

        console.log('a photo stands in for the icon');
        {
            const page = await freshPage(browser, SUBJECT);
            const worn = await page.evaluate(async () => {
                const portrait = () => {
                    const canvas = document.createElement('canvas');
                    canvas.width = canvas.height = 200;
                    const ctx = canvas.getContext('2d');
                    ctx.fillStyle = '#C08552'; ctx.fillRect(0, 0, 200, 200);
                    return canvas.toDataURL('image/jpeg', 0.8);
                };
                nodes.update({ id: 'a1', photos: [{ id: 'p1', dataUrl: portrait() }] });
                refreshNodeIcons();
                await new Promise(r => setTimeout(r, 600));
                return { shape: nodes.get('a1').shape, isPhoto: nodes.get('a1').image.startsWith('data:image/jpeg'),
                         untouched: nodes.get('a2').shape };
            });
            // A wide photo must be cropped to the circle, not squashed into
            // it, and which part shows is the user's to choose.
            const framed = await page.evaluate(async () => {
                const wide = (() => {
                    const canvas = document.createElement('canvas');
                    canvas.width = 600; canvas.height = 200;
                    const ctx = canvas.getContext('2d');
                    ctx.fillStyle = '#FF0000'; ctx.fillRect(0, 0, 200, 200);
                    ctx.fillStyle = '#00FF00'; ctx.fillRect(200, 0, 200, 200);
                    ctx.fillStyle = '#0000FF'; ctx.fillRect(400, 0, 200, 200);
                    return canvas.toDataURL('image/jpeg', 1);
                })();
                const read = url => new Promise(resolve => {
                    const img = new Image();
                    img.onload = () => {
                        const canvas = document.createElement('canvas');
                        canvas.width = img.width; canvas.height = img.height;
                        const ctx = canvas.getContext('2d');
                        ctx.drawImage(img, 0, 0);
                        const middle = ctx.getImageData(img.width / 2, img.height / 2, 1, 1).data;
                        resolve({ square: img.width === img.height, centre: Array.from(middle).slice(0, 3) });
                    };
                    img.src = url;
                });

                nodes.update({ id: 'a2', photos: [{ id: 'wide', dataUrl: wide }] });
                const centred = await makeFace(wide, null);
                nodes.update({ id: 'a2', face: { photoId: 'wide', frame: { zoom: 1, offsetX: 0, offsetY: 0 }, dataUrl: centred } });
                refreshNodeIcons();
                const asAdded = await read(centred);

                // Dragged a full width to the left: the far side shows.
                const moved = await makeFace(wide, { zoom: 1, offsetX: -1, offsetY: 0 });
                nodes.update({ id: 'a2', face: { photoId: 'wide', frame: { zoom: 1, offsetX: -1, offsetY: 0 }, dataUrl: moved } });
                refreshNodeIcons();
                const asFramed = await read(moved);

                return { asAdded, asFramed, used: faceOf(nodes.get('a2')) === moved };
            });
            check('a wide photo is cut to a square', framed.asAdded.square, true);
            check('centred on what was in the middle', framed.asAdded.centre[1] > 200, true);
            check('reframing changes what the circle shows', framed.asFramed.centre[2] > 200, true);
            check('and the graph draws the framed cut', framed.used, true);

            check('an entity with a photo wears it', worn.shape, 'circularImage');
            check('the photo itself, not the glyph', worn.isPhoto, true);
            check('one without keeps its icon', worn.untouched, 'image');

            await page.reload();
            await page.waitForTimeout(4000);
            check('a refresh keeps the face', await page.evaluate(() => nodes.get('a1').shape), 'circularImage');

            const back = await page.evaluate(async () => {
                removePhotoFromNode('a1', 'p1');
                await new Promise(r => setTimeout(r, 600));
                return { shape: nodes.get('a1').shape, isGlyph: nodes.get('a1').image.indexOf('svg') !== -1 };
            });
            check('removing it brings the icon back', back.shape, 'image');
            check('drawn from its kind again', back.isGlyph, true);
            check('no errors', page.errors, []);
            await page.close();

            // A square photo in an export is the giveaway that it was
            // pasted in rather than drawn, so both exports are probed on
            // their pixels, not on their markup.
            const exported = await freshPage(browser, SUBJECT);
            const round = await exported.evaluate(async () => {
                const red = (() => {
                    const canvas = document.createElement('canvas');
                    canvas.width = 400; canvas.height = 200;
                    const ctx = canvas.getContext('2d');
                    ctx.fillStyle = '#FF0000'; ctx.fillRect(0, 0, 400, 200);
                    return canvas.toDataURL('image/jpeg', 1);
                })();
                nodes.update({ id: 'a1', photos: [{ id: 'p1', dataUrl: red }] });
                refreshNodeIcons();
                await new Promise(r => setTimeout(r, 3500));
                network.moveTo({ position: { x: 0, y: 0 }, scale: 1 });
                await new Promise(r => setTimeout(r, 400));

                const radius = nodes.get('a1').size;
                const isRed = pixel => pixel[0] > 200 && pixel[1] < 80;

                // Both exports are built from the entity positions, so
                // both are probed through the frame the builder chose.
                let svgText = '';
                const realBlob = window.Blob;
                window.Blob = function(parts, opts) {
                    if (opts && opts.type === 'image/svg+xml') svgText = parts.join('');
                    return new realBlob(parts, opts);
                };
                exportSVG();
                window.Blob = realBlob;

                let pngUrl = null;
                const realClick = HTMLAnchorElement.prototype.click;
                HTMLAnchorElement.prototype.click = function() { pngUrl = this.href; };
                exportPNG();
                await new Promise(r => setTimeout(r, 2000));
                HTMLAnchorElement.prototype.click = realClick;

                const box = svgText.match(/viewBox="([-\d.]+) ([-\d.]+) ([\d.]+) ([\d.]+)"/).slice(1).map(Number);
                const at = network.getPositions(['a1']).a1;
                const probe = (url, scale) => new Promise(resolve => {
                    const img = new Image();
                    img.onload = () => {
                        const canvas = document.createElement('canvas');
                        canvas.width = img.width; canvas.height = img.height;
                        const ctx = canvas.getContext('2d');
                        ctx.drawImage(img, 0, 0);
                        const cx = (at.x - box[0]) * scale, cy = (at.y - box[1]) * scale;
                        const read = (dx, dy) => Array.from(ctx.getImageData(
                            Math.round(cx + dx), Math.round(cy + dy), 1, 1).data).slice(0, 3);
                        resolve({ centre: read(0, 0), corner: read(radius * 0.82 * scale, radius * 0.82 * scale) });
                    };
                    img.onerror = () => resolve(null);
                    img.src = url;
                });

                const fromPng = pngUrl ? await probe(pngUrl, 2) : null;
                const fromSvg = await probe('data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svgText), 1);

                return {
                    pngRendered: !!fromPng,
                    pngHasPhoto: !!fromPng && isRed(fromPng.centre),
                    pngCornerRed: !!fromPng && isRed(fromPng.corner),
                    svgRendered: !!fromSvg,
                    svgHasPhoto: !!fromSvg && isRed(fromSvg.centre),
                    svgCornerRed: !!fromSvg && isRed(fromSvg.corner)
                };
            });
            check('the PNG export renders', round.pngRendered, true);
            check('the PNG export holds the photo', round.pngHasPhoto, true);
            check('and cuts it to a circle', round.pngCornerRed, false);
            check('the SVG export renders', round.svgRendered, true);
            check('holds the photo too', round.svgHasPhoto, true);
            check('and cuts it to a circle as well', round.svgCornerRed, false);
            check('no errors', exported.errors, []);
            await exported.close();
        }

        console.log('a line never runs through a label');
        {
            const page = await freshPage(browser, null);
            const crossed = await page.evaluate(async () => {
                const put = (id, label, x, y) => {
                    const data = buildNodeData('company', label, '', null);
                    data.id = id; data.tags = []; data.photos = [];
                    data.x = x; data.y = y; data.physics = false;
                    nodes.add(data);
                };
                // An edge drawn straight through where the middle label sits.
                put('left', 'Left End', -400, 60);
                put('right', 'Right End', 400, 60);
                put('mid', 'White Phosphorus', 0, 20);
                // A colour no anti-aliased grey letter can be mistaken for.
                edges.add({ id: 'crossing', from: 'left', to: 'right', color: { color: '#FF0000' }, font: edgeFontTheme() });
                await new Promise(r => setTimeout(r, 2500));
                network.moveTo({ position: { x: 0, y: 40 }, scale: 1 });
                await new Promise(r => setTimeout(r, 600));

                const canvas = document.querySelector('#mynetwork canvas');
                const ctx = canvas.getContext('2d');
                const ratio = canvas.width / canvas.clientWidth;
                const at = network.canvasToDOM(network.getPositions(['mid']).mid);
                const size = nodes.get('mid').size;

                // Well inside the label's own plate, where the line would run.
                const width = Math.round(100 * ratio);
                const data = ctx.getImageData(
                    Math.round(at.x * ratio - width / 2),
                    Math.round((at.y + size + 7) * ratio),
                    width, Math.round(16 * ratio)).data;

                let line = 0, ink = 0;
                for (let i = 0; i < data.length; i += 4) {
                    const r = data[i], g = data[i + 1], b = data[i + 2];
                    if (r > 90 && g < 60 && b < 60) line++;
                    if (r > 200 && g > 200 && b > 200) ink++;
                }
                return { line, ink, plate: nodes.get('mid').font.background };
            });
            check('the label sits on a plate', !!crossed.plate, true);
            check('the label is drawn', crossed.ink > 100, true);
            check('and no line shows through it', crossed.line, 0);
            check('no errors', page.errors, []);
            await page.close();
        }

        console.log('following one entity through a crowded case');
        {
            const page = await freshPage(browser, null);
            const focus = await page.evaluate(async () => {
                const make = (id, type, value) => {
                    const data = buildNodeData(type, value, '', null);
                    data.id = id; data.tags = []; data.photos = [];
                    nodes.add(data);
                };
                make('hub', 'person', 'Camille Berthier');
                const kinds = ['email', 'phone', 'id', 'address', 'company', 'server', 'note'];
                const links = [];
                for (let i = 0; i < 18; i++) {
                    make('n' + i, kinds[i % kinds.length], kinds[i % kinds.length] + '-' + i);
                    links.push({ id: 'h' + i, from: 'hub', to: 'n' + i });
                }
                // A link carrying the colour of its relation, to be sure the
                // fade does not repaint it.
                links.push({ id: 'rel', from: 'n0', to: 'n1', label: 'FATHER',
                             color: { color: '#8B5CF6' }, font: edgeFontTheme() });
                edges.add(links);
                await new Promise(r => setTimeout(r, 4000));

                const opacityOf = id => {
                    const colour = edges.get(id).color;
                    return colour && colour.opacity !== undefined ? colour.opacity : 1;
                };
                const before = opacityOf('h3');
                focusOnNeighbours('n3');
                await new Promise(r => setTimeout(r, 300));

                const read = () => ({
                    ownLink: opacityOf('h3'),
                    ownWidth: edges.get('h3').width,
                    otherLink: opacityOf('h5'),
                    neighbour: nodes.get('hub').opacity,
                    stranger: nodes.get('n7').opacity,
                    relationColour: edges.get('rel').color.color
                });
                const during = read();

                clearNeighbourFocus();
                await new Promise(r => setTimeout(r, 300));
                const after = read();
                return { before, during, after };
            });

            check('nothing is faded to start with', focus.before, 1);
            check('the links of the entity picked stand out', focus.during.ownLink, 1);
            check('and are drawn heavier', focus.during.ownWidth, 4);
            check('every other link fades', focus.during.otherLink < 0.2, true);
            check('what it is attached to stays lit', focus.during.neighbour, 1);
            check('the rest of the case fades', focus.during.stranger < 0.2, true);
            check('a link keeps the colour of its relation', focus.during.relationColour, '#8B5CF6');
            check('unpicking brings everything back', focus.after.otherLink, 1);
            check('at its own weight', focus.after.ownWidth, 2);
            check('no errors', page.errors, []);
            await page.close();
        }

        console.log('several links between the same two entities');
        {
            const page = await freshPage(browser, null);
            const parallel = await page.evaluate(async () => {
                const put = (id, type, label, x, y) => {
                    const data = buildNodeData(type, label, '', null);
                    data.id = id; data.tags = []; data.photos = [];
                    data.x = x; data.y = y; data.physics = false;
                    nodes.add(data);
                };
                put('a', 'person', 'Camille', -220, 0);
                put('b', 'company', 'ACME', 220, 0);
                edges.add([
                    { id: 'e1', from: 'a', to: 'b', label: 'WORKS AT', font: edgeFontTheme() },
                    { id: 'e2', from: 'a', to: 'b', label: 'OWNS', font: edgeFontTheme() },
                    // Written the other way round, still the same pair.
                    { id: 'e3', from: 'b', to: 'a', label: 'PAYS', font: edgeFontTheme() }
                ]);
                await new Promise(r => setTimeout(r, 3000));
                network.moveTo({ position: { x: 0, y: 0 }, scale: 1 });
                await new Promise(r => setTimeout(r, 800));

                const paths = edges.get().map(e => JSON.stringify(e.smooth));
                const distinct = new Set(paths).size;

                // Count the separate lines crossing a cut clear of the labels.
                const canvas = document.querySelector('#mynetwork canvas');
                const ctx = canvas.getContext('2d');
                const ratio = canvas.width / canvas.clientWidth;
                const cut = network.canvasToDOM({ x: 120, y: 0 });
                const strip = ctx.getImageData(
                    Math.round(cut.x * ratio), Math.round((cut.y - 160) * ratio),
                    1, Math.round(320 * ratio)).data;
                let lines = 0, inLine = false;
                for (let i = 0; i < strip.length; i += 4) {
                    const r = strip[i], g = strip[i + 1], b = strip[i + 2];
                    const onLine = r > 50 && r < 130 && Math.abs(r - g) < 20 && b >= r;
                    if (onLine && !inLine) lines++;
                    inLine = onLine;
                }

                // The export has to bow them the same way or they come back
                // out as one line.
                let svgText = '';
                const realBlob = window.Blob;
                window.Blob = function(bits, opts) {
                    if (opts && opts.type === 'image/svg+xml') svgText = bits.join('');
                    return new realBlob(bits, opts);
                };
                exportSVG();
                window.Blob = realBlob;

                edges.remove(['e2', 'e3']);
                await new Promise(r => setTimeout(r, 1200));

                return {
                    distinct, lines,
                    curvesInExport: (svgText.match(/<path d="M /g) || []).length,
                    survivor: edges.get('e1').smooth
                };
            });
            check('each link is given its own path', parallel.distinct, 3);
            check('three separate lines are drawn', parallel.lines, 3);
            check('the export bows them too', parallel.curvesInExport, 3);
            check('and the last one left is a plain line', parallel.survivor, { type: 'continuous' });
            check('no errors', page.errors, []);
            await page.close();
        }

        console.log('an image export of a case that fetched favicons');
        {
            const page = await freshPage(browser, null);
            const exported = await page.evaluate(async (iconPort) => {
                const toasts = [];
                const realToast = window.showToast;
                window.showToast = (message, kind) => { toasts.push(kind + ': ' + message); return realToast(message, kind); };

                let grabbed = null;
                const realClick = HTMLAnchorElement.prototype.click;
                HTMLAnchorElement.prototype.click = function() { grabbed = { name: this.download, href: this.href }; };

                const site = (id, where) => {
                    const data = buildNodeData('id', id, 'x.com', null);
                    data.id = id; data.tags = []; data.photos = [];
                    data.shape = 'image';
                    data.image = 'http://127.0.0.1:' + iconPort + where;
                    nodes.add(data);
                };
                site('shared', '/open/favicon.svg');
                site('withheld', '/closed/favicon.svg');
                await new Promise(r => setTimeout(r, 3000));

                // The live canvas is tainted by now: reading it back throws.
                let liveCanvasReadable = true;
                try { document.querySelector('#mynetwork canvas').toDataURL('image/png'); }
                catch (err) { liveCanvasReadable = false; }

                exportPNG();
                await new Promise(r => setTimeout(r, 4000));
                HTMLAnchorElement.prototype.click = realClick;
                window.showToast = realToast;

                let drawn = null;
                if (grabbed && grabbed.href.indexOf('data:image/png') === 0) {
                    drawn = await new Promise(resolve => {
                        const img = new Image();
                        img.onload = () => {
                            const canvas = document.createElement('canvas');
                            canvas.width = img.width; canvas.height = img.height;
                            const ctx = canvas.getContext('2d');
                            ctx.drawImage(img, 0, 0);
                            const data = ctx.getImageData(0, 0, img.width, img.height).data;
                            let lit = 0, favicon = 0, glyph = 0;
                            for (let i = 0; i < data.length; i += 4) {
                                const r = data[i], g = data[i + 1], b = data[i + 2];
                                if (r > 40 || g > 40 || b > 40) lit++;
                                // The favicon the site handed over.
                                if (r < 90 && g > 180 && b > 180) favicon++;
                                // The handle's own colour, for the one it did not.
                                if (r > 200 && g > 70 && g < 150 && b > 140) glyph++;
                            }
                            resolve({ lit, favicon, glyph });
                        };
                        img.onerror = () => resolve(null);
                        img.src = grabbed.href;
                    });
                }
                return {
                    toasts, liveCanvasReadable, name: grabbed && grabbed.name, drawn,
                    missed: faviconsMissed()
                };
            }, ICON_PORT);

            check('the live canvas really is tainted', exported.liveCanvasReadable, false);
            check('the export still succeeds', exported.toasts.indexOf('success: PNG export complete.') !== -1, true);
            check('a PNG comes out', exported.name, 'GraphOSINT-export.png');
            check('with the case drawn in it', exported.drawn && exported.drawn.lit > 2000, true);
            check('the favicon a site hands over is in the file',
                exported.drawn && exported.drawn.favicon > 500, true);
            check('the one it withholds falls back to the category icon',
                exported.drawn && exported.drawn.glyph > 300, true);
            check('and the fallback is reported', exported.missed, 1);
            check('no errors', page.errors, []);
            await page.close();
        }

        console.log('an entity that is only a lead');
        {
            const page = await freshPage(browser, null);
            const made = await page.evaluate(async () => {
                openNodeModalAtPos();
                document.getElementById('nodeType').value = 'email';
                syncTypeFields();
                document.getElementById('nodeValue').value = 'maybe@example.com';
                writeField('nodeStatus', 'UNCONFIRMED');
                saveNewNode();
                await new Promise(r => setTimeout(r, 1500));

                // And a second one, to prove the choice does not carry over.
                openNodeModalAtPos();
                const nextOpensOn = readField('nodeStatus');
                document.getElementById('nodeType').value = 'email';
                syncTypeFields();
                document.getElementById('nodeValue').value = 'sure@example.com';
                saveNewNode();
                await new Promise(r => setTimeout(r, 1500));

                const lead = nodes.get().find(n => n.label === 'maybe@example.com');
                const sure = nodes.get().find(n => n.label === 'sure@example.com');
                openSidebarFor(lead.id);
                return {
                    nextOpensOn,
                    status: lead.details.Status,
                    sureStatus: sure.details.Status,
                    unconfirmed: isUnconfirmed(lead.details),
                    panelSaysSo: /UNCONFIRMED/.test(document.getElementById('sidebar-content').textContent),
                    leadId: lead.id, sureId: sure.id
                };
            });
            check('the entity is saved as a lead', made.status, 'UNCONFIRMED');
            check('the panel says so', made.panelSaysSo, true);
            check('the next entity starts confirmed', made.nextOpensOn, 'CONFIRMED');
            check('and is saved that way', made.sureStatus, 'CONFIRMED');

            // The dashed ring is drawn, and only around the lead.
            const rings = await page.evaluate(async (ids) => {
                const amberAround = async (id) => {
                    network.moveTo({ position: network.getPositions([id])[id], scale: 1 });
                    await new Promise(r => setTimeout(r, 500));
                    const canvas = document.querySelector('#mynetwork canvas');
                    const ctx = canvas.getContext('2d');
                    const ratio = canvas.width / canvas.clientWidth;
                    const at = network.canvasToDOM(network.getPositions([id])[id]);
                    const radius = (nodes.get(id).size + 5) * ratio;
                    const box = ctx.getImageData(
                        Math.round(at.x * ratio - radius - 6), Math.round(at.y * ratio - radius - 6),
                        Math.round(radius * 2 + 12), Math.round(radius * 2 + 12)).data;
                    let amber = 0;
                    for (let i = 0; i < box.length; i += 4) {
                        if (box[i] > 200 && box[i + 1] > 120 && box[i + 1] < 190 && box[i + 2] < 70) amber++;
                    }
                    return amber;
                };
                return { lead: await amberAround(ids.leadId), sure: await amberAround(ids.sureId) };
            }, { leadId: made.leadId, sureId: made.sureId });
            check('a lead wears a dashed ring', rings.lead > 150, true);
            check('a confirmed entity does not', rings.sure < 40, true);

            const changed = await page.evaluate(async (id) => {
                setNodeStatus(id, 'CONFIRMED');
                await new Promise(r => setTimeout(r, 400));
                return nodes.get(id).details.Status;
            }, made.leadId);
            check('it can be confirmed later', changed, 'CONFIRMED');

            // A case export calls it something else; it means the same.
            check('a candidate from a case export is a lead',
                await page.evaluate(() => normaliseStatus('candidate')), 'UNCONFIRMED');
            check('and a verified one is not',
                await page.evaluate(() => normaliseStatus('verified')), 'CONFIRMED');
            check('no errors', page.errors, []);
            await page.close();
        }

        console.log('an entity of no particular kind');
        {
            const page = await freshPage(browser, null);
            const made = await page.evaluate(async () => {
                openNodeModalAtPos();
                document.getElementById('nodeType').value = 'other';
                syncTypeFields();
                const offered = document.querySelectorAll('#icon-grid .icon-pick').length;
                document.querySelector('[data-icon="vehicle"]').click();
                document.getElementById('nodeValue').value = 'Renault Clio AB-123-CD';
                saveNewNode();
                await new Promise(r => setTimeout(r, 1200));
                const node = nodes.get()[0];
                openSidebarFor(node.id);
                return {
                    offered: offered,
                    icon: node.details.Icon,
                    drawnWithIt: node.image.indexOf(encodeURIComponent('M18.92 6.01')) !== -1,
                    panelMentionsIcon: /Icon/i.test(document.getElementById('sidebar-content').textContent)
                };
            });
            check('several icons are offered', made.offered > 8, true);
            check('the pick is kept', made.icon, 'vehicle');
            check('and is what the entity is drawn with', made.drawnWithIt, true);
            check('the pick is not shown as a fact about the entity', made.panelMentionsIcon, false);

            await page.reload();
            await page.waitForTimeout(4000);
            const back = await page.evaluate(() => {
                const node = nodes.get()[0];
                return { icon: node.details.Icon, drawnWithIt: node.image.indexOf(encodeURIComponent('M18.92 6.01')) !== -1 };
            });
            check('a refresh keeps the pick', back.icon, 'vehicle');
            check('and keeps drawing it', back.drawnWithIt, true);
            check('no errors', page.errors, []);
            await page.close();
        }

        console.log('creating never deletes');
        {
            const page = await freshPage(browser, null);
            const result = await page.evaluate(async () => {
                const create = async (value, site) => {
                    openNodeModalAtPos();
                    document.getElementById('nodeType').value = 'id';
                    syncTypeFields();
                    document.getElementById('nodeValue').value = value;
                    document.getElementById('nodeSite').value = site;
                    addSiteFromInputs();
                    saveNewNode();
                    await new Promise(r => setTimeout(r, 400));
                };
                await create('kamiberth', 'x.com');
                await create('kamiberth', 'x.com');
                const toast = document.querySelector('.toast.error');
                const action = toast && toast.querySelector('.toast-action-btn');
                if (action) { action.click(); await new Promise(r => setTimeout(r, 400)); }
                return { entities: nodes.length, action: action && action.textContent };
            });
            check('a duplicate value keeps both entities', result.entities, 2);
            check('and offers to show, not to merge', result.action, 'Show');
            check('no errors', page.errors, []);
            await page.close();
        }
    } finally {
        await browser.close();
        server.close();
        iconHost.close();
        fs.rmSync(directory, { recursive: true, force: true });
    }

    console.log('\npassed ' + passed + ', failed ' + failed);
    process.exit(failed ? 1 : 0);
}

main().catch(err => { console.error(err); process.exit(1); });
