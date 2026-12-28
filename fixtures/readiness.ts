// NOTE AC25 / AC26 / R17 / R23 — collection-failure fixtures. Each makes ONE readiness
// or confirmation guarantee impossible so the collector must report
// `unavailable`, never a snapshot:
//   font-never-resolves  a FontFace whose source request the fixture server holds open
//                        forever, so document.fonts never settles;
//   state-unreachable    a click handler that does nothing, so the declared after-state
//                        confirmation (body.advanced) is never observed;
//   unstable-geometry    the bound control moves every animation frame, so the
//                        stability sampler never sees two equal samples.
const BASE = `*{box-sizing:border-box} body{margin:16px;background:#fff8dd;color:#493400;font:12px Arial}
    button{font:12px Arial;min-height:44px;min-width:64px;padding:0 8px;border:1px solid #493400;background:#fff8dd;color:#493400;border-radius:4px}
    [data-subject=answer]{font:19px Georgia} .sequence-row{height:44px;border-bottom:1px solid #493400;padding:12px 0}`;

const ROWS = ["Browser holds token", "Backend issues token", "Sync receives token", "Browser clears token"]
  .map((t, i) => `<div class="sequence-row" data-subject="sequence-row-${i}">${i + 1}. ${t}</div>`)
  .join("");

/** The URL path the fixture server never answers (a pending fetch keeps the FontFace loading). */
export const STALL_PATH = "/stall.woff2";

export function fontNeverResolves(): string {
  return `<!doctype html><html lang="en"><meta charset="utf-8"><title>font never resolves</title>
  <style>${BASE}</style><main>
    <button data-subject="control">Next</button>
    <div data-subject="sequence">${ROWS}</div>
    <p data-subject="answer">The browser holds the token.</p><footer>The browser holds the token.</footer>
  </main><script>
    // NOTE the stalled font load is started AFTER the window load event: a pending font
    // request that begins before the load event holds the navigation open (page.goto never resolves),
    // which would make this a navigation failure rather than the readiness failure it is
    // meant to exercise. Post-load, document.fonts.status flips to "loading" and stays there.
    window.addEventListener('load', () => {
      const face = new FontFace('StallFont', 'url(${STALL_PATH})', { display: 'block' });
      document.fonts.add(face);
      face.load().catch(() => {});
      document.body.style.fontFamily = 'StallFont, Arial';
    });
    document.querySelector('button').addEventListener('click',()=>document.body.classList.add('advanced'))
  </script></html>`;
}

export function stateUnreachable(): string {
  return `<!doctype html><html lang="en"><meta charset="utf-8"><title>state unreachable</title>
  <style>${BASE}</style><main>
    <button data-subject="control">Next</button>
    <div data-subject="sequence">${ROWS}</div>
    <p data-subject="answer">The browser holds the token.</p><footer>The browser holds the token.</footer>
  </main><script>
    // The handler runs but never reaches the declared after state: no body.advanced is ever set.
    document.querySelector('button').addEventListener('click', () => { document.body.dataset.clicked = 'yes'; })
  </script></html>`;
}

export function unstableGeometry(): string {
  return `<!doctype html><html lang="en"><meta charset="utf-8"><title>unstable geometry</title>
  <style>${BASE} button{position:relative}</style><main>
    <button data-subject="control">Next</button>
    <div data-subject="sequence">${ROWS}</div>
    <p data-subject="answer">The browser holds the token.</p><footer>The browser holds the token.</footer>
  </main><script>
    let t = 0;
    const el = document.querySelector('button');
    const step = () => { t += 1; el.style.top = (t % 2 === 0 ? 0 : 3) + 'px'; requestAnimationFrame(step); };
    requestAnimationFrame(step);
    el.addEventListener('click',()=>document.body.classList.add('advanced'))
  </script></html>`;
}
