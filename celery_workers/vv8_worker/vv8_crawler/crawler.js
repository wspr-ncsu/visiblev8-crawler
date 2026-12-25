const { URL } = require('url');
const puppeteer = require('puppeteer-extra');
const { TimeoutError } = require('puppeteer-core');
const PuppeteerExtraPluginStealth = require('puppeteer-extra-plugin-stealth');
const fs = require( 'fs' );
// Tuning parameters
// Per Juestock et al. 30s + 15s for page load
const DEFAULT_NAV_TIME = 45;
const DEFAULT_LOITER_TIME = 15;
// Limits for --basic-interact
const MAX_SCROLL_STEPS = 8;
const MAX_INTERACTION_TIME = 10;
// Chrome refuses captures above 16384 x 16384 pixels in area
const MAX_SCREENSHOT_SIDE = 16000;

const sleep = ms => new Promise(r => setTimeout(r, ms));
 
// Runs in the page: go back to the top and return a viewport point over whitespace, or null
function findWhitespace() {
    const skip =
        "a, button, input, textarea, select, label, summary, iframe, object, embed, img, svg, canvas, video, audio, " +
        "[onclick], [role=button], [role=link], [tabindex], [contenteditable]";
    window.scrollTo({ top: 0, behavior: "instant" });
    for (let y = 10; y < window.innerHeight; y += 20) {
        for (let x = 10; x < window.innerWidth; x += 20) {
            const el = document.elementFromPoint(x, y);
            if (!el || el.closest(skip) || getComputedStyle(el).cursor === "pointer") continue;
            const overText = [...el.childNodes].some((node) => {
                if (node.nodeType !== Node.TEXT_NODE || !node.data.trim()) return false;
                const range = document.createRange();
                range.selectNode(node);
                return [...range.getClientRects()].some(
                    (r) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom,
                );
            });
            if (!overText) return { x, y };
        }
    }
    return null;
}

// Best effort: scroll down, return to the top and click once on whitespace
async function interact(page) {
    const deadline = Date.now() + MAX_INTERACTION_TIME * 1000;
    const run = async () => {
        const [width, height] = await page.evaluate(() => [innerWidth, innerHeight]);
        await page.mouse.move(width / 2, height / 2);
        for (let i = 0; i < MAX_SCROLL_STEPS && Date.now() < deadline; i++) {
            await page.mouse.wheel({ deltaY: height });
            await sleep(300);
        }
        const point = await page.evaluate(findWhitespace);
        if (point && Date.now() < deadline) await page.mouse.click(point.x, point.y);
    };
    // The page may navigate, close or hang at any point, none of which should fail the crawl
    await Promise.race([
        run().catch((ex) => console.log("Interaction stopped:", ex.message)),
        sleep(MAX_INTERACTION_TIME * 1000),
    ]);
}

// Best effort: full page, scaled down if chrome says it is too large, otherwise no screenshot
async function screenshot(page, path) {
    try {
        try {
            await page.screenshot({ path, fullPage: true });
        } catch (ex) {
            if (!/too large/i.test(ex.message)) throw ex;
            const client = await page.target().createCDPSession();
            const { width, height } = (await client.send("Page.getLayoutMetrics")).cssContentSize;
            const scale = Math.min(1, MAX_SCREENSHOT_SIDE / Math.max(width, height));
            console.log(`Page is too large (${width}x${height}), scaling screenshot by ${scale}`);
            await page.screenshot({ path, clip: { x: 0, y: 0, width, height, scale } });
        }
    } catch (ex) {
        console.log("Screenshot omitted:", ex.message);
    }
}

// CLI entry point
function main() {
    const { program } = require('commander');
    const default_crawler_args = [
                    "--disable-setuid-sandbox",
                    "--no-sandbox",
                    //' --enable-logging=stderr',
                    '--enable-automation',
                    //'--v=1'
                ];
    const crawler_args = process.argv.slice(5);

    program
        .version('1.0.0');
    program
        .command("visit <URL> <uid>")
        .option( '--headless <headless>', 'Which headless mode to run visiblev8', 'new')
        .option( '--loiter-time <loiter_time>', 'Amount of time to loiter on a webpage', DEFAULT_LOITER_TIME)
        .option( '--nav-time <nav_time>', 'Amount of time to wait for a page to load', DEFAULT_NAV_TIME)
        .option( '--basic-interact', 'Scroll down the page, return to the top and click once on whitespace before loitering')
        .allowUnknownOption(true)
        .description("Visit the given URL and store it under the UID, creating a page record and collecting all data")
        .action(async function(input_url, uid, options) {
            let combined_crawler_args = default_crawler_args.concat(crawler_args);
            let show_log = false;
            const user_data_dir = `/tmp/${uid}`;

            if ( combined_crawler_args.includes( '--show-chrome-log' ) ) {
                show_log = true;
                combined_crawler_args = combined_crawler_args.filter( function( item ) {
                    return item !== '--show-chrome-log';
                } );
            }

            if ( combined_crawler_args.includes( '--no-headless' ) ) {
                options.headless = false;
                combined_crawler_args = combined_crawler_args.filter( function( item ) {
                    return item !== '--no-headless';
                } );
            }

            if ( combined_crawler_args.includes( '--no-screenshot' ) ) {
                options.disable_screenshots = true;
                combined_crawler_args = combined_crawler_args.filter( function( item ) {
                    return item !== '--no-screenshot';
                } );
            }

            // Ours, not a chrome flag
            combined_crawler_args = combined_crawler_args.filter( function( item ) {
                return item !== '--basic-interact';
            } );

            if ( show_log ) {
                console.log( `Using user data dir: ${user_data_dir}` );
                console.log(`Running chrome with, screenshot set to ${!options.disable_screenshots}, 
                headless set to ${options.headless} 
                and args: ${combined_crawler_args.join(' ')} to crawl ${input_url}`)
            }

            puppeteer.use(PuppeteerExtraPluginStealth());
            const browser = await puppeteer.launch({
                headless: options.headless,
                userDataDir: user_data_dir,
                dumpio: show_log,
                executablePath: '/opt/chromium.org/chromium/chrome',
                args: combined_crawler_args,
                timeout: 60 * 1000,
                protocolTimeout: 60 * 1000,
            });

            const page = await browser.newPage( { viewport: null } );
            const url = new URL(input_url);
            if ( options.basicInteract ) {
                // An open dialog blocks scrolling, clicking and the screenshot
                page.on( 'dialog', dialog => dialog.accept().catch( () => {} ) );
            }
            try {
                let loiter_ms = options.loiterTime * 1000;
                try{
                    await page.goto(url, {
                        timeout: options.navTime * 1000,
                        waitUntil: 'networkidle0'
                    });
                } catch (ex) {
                    if ( ex instanceof TimeoutError ) {
                        loiter_ms *= 2;
                    } else {
                        throw ex;
                    }
                }
                if ( options.basicInteract )
                    await interact(page);
                await sleep(loiter_ms);
                if ( !options.disable_screenshots )
                    await screenshot(page, `./${uid}.png`);

            } catch (ex) {
                console.error(ex);
                process.exitCode = -1;
            }
            console.log( 'Pid of browser process', browser.process().pid )
            await page.close();
            await browser.close();
            console.log(`Finished crawling, ${url} cleaning up...`);
            // Throw away user data
            await fs.promises.rm(user_data_dir, { recursive: true, force: true });
            
        });
    program.parse(process.argv);
}

main();
