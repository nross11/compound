// Tap ticks on iPhone.
// Safari has no vibrate API, but iOS plays a system haptic when a finger
// flips an <input type="checkbox" switch>. We put an invisible switch inside
// a button, covering it, so the tap lands on the switch. The click bubbles up
// to the button and runs its normal action. Since iOS 26.5 this only works
// for real finger taps, never for script clicks or timers.
(function () {
  function tick(btn) {
    if (!btn || btn.querySelector(":scope > .cx-tick")) return;
    var i = document.createElement("input");
    i.type = "checkbox";
    i.setAttribute("switch", "");
    i.className = "cx-tick";
    i.tabIndex = -1;
    i.setAttribute("aria-hidden", "true");
    btn.classList.add("cx-tick-host"); // position: relative, so the switch covers just this button
    btn.appendChild(i);
  }
  window.cxTick = tick;

  // Buttons in the prebuilt Log screen (app.js has no source here).
  var SELECTORS = [
    '.cx-daynav > button[aria-label="Previous day"]',
    '.cx-daynav > button[aria-label="Next day"]',
    'button[aria-label="Log it"]'
  ].join(",");
  var queued = false;
  function scan() {
    queued = false;
    document.querySelectorAll(SELECTORS).forEach(tick);
  }
  new MutationObserver(function () {
    if (!queued) { queued = true; requestAnimationFrame(scan); }
  }).observe(document.documentElement, { childList: true, subtree: true });
  scan();
})();
