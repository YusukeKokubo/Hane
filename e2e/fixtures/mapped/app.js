"use strict";(()=>{function n(e){throw new Error(`mapped failure: ${e}`)}function t(){n("button")}document.getElementById("boom").addEventListener("click",t);setTimeout(()=>{let e=document.createElement("div");e.id="late-banner",e.style.height="120px",e.textContent="late banner",document.body.prepend(e)},300);})();
//# sourceMappingURL=app.js.map
