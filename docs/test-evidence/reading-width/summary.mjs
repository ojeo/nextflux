import fs from "node:fs";
const dir = "docs/test-evidence/reading-width/";
const b = JSON.parse(fs.readFileSync(dir + "before-report.json", "utf8"));
const a = JSON.parse(fs.readFileSync(dir + "after-report.json", "utf8"));
const by = (r, name) => r.scenarios.find((s) => s.name === name);
const row = (cells) => "| " + cells.join(" | ") + " |";
console.log("=== default widths ===");
console.log(row(["viewport","phase","readingArea","wrapper","util%","pFont","titleFont","lineHeight"]));
for (const [w, bn, an] of [[1280,"default-1280","fluid-default-1280"],[1920,"default-1920","fluid-default-1920"],[2560,"default-2560","fluid-default-2560"]]) {
  for (const [phase, e] of [["before", by(b,bn)], ["after", by(a,an)]]) {
    const m = e.measurement;
    console.log(row([w, phase, m.readingAreaWidth.toFixed(2), m.wrapper.width.toFixed(2), ((m.wrapper.width/m.readingAreaWidth)*100).toFixed(1), m.paragraph.fontSize, m.title.fontSize, m.paragraph.lineHeight]));
  }
}
console.log("=== 1920 width settings ===");
console.log(row(["phase","scenario","readingArea","wrapper","maxWidth","pFont","titleFont"]));
for (const n of ["maxwidth-50-1920","default-1920","maxwidth-80-1920"]) { const e=by(b,n); const m=e.measurement; console.log(row(["before",n,m.readingAreaWidth.toFixed(2),m.wrapper.width.toFixed(2),m.wrapper.maxWidth,m.paragraph.fontSize,m.title.fontSize])); }
for (const n of ["fluid-default-1920","percent-50-1920","percent-75-1920","percent-100-1920","fixed-400-1920","fixed-900-1920","fixed-1600-1920"]) { const e=by(a,n); const m=e.measurement; console.log(row(["after",n,m.readingAreaWidth.toFixed(2),m.wrapper.width.toFixed(2),m.wrapper.maxWidth,m.paragraph.fontSize,m.title.fontSize])); }
console.log("=== font size matrix (1920) ===");
console.log(row(["configured","before p","before title","after p","after title"]));
for (const n of [14,16,18,20,22,24]) { const bm=by(b,"fontsize-"+n+"-1920").measurement; const am=by(a,"fontsize-"+n+"-1920").measurement; console.log(row([n+"px",bm.paragraph.fontSize,bm.title.fontSize,am.paragraph.fontSize,am.title.fontSize])); }
console.log("=== interface font matrix (1920, body=16) ===");
console.log(row(["interface","before root","before p","after root","after p"]));
for (const n of ["14","18"]) { const bm=by(b,"interface-"+n+"-1920").measurement; const am=by(a,"interface-"+n+"-1920").measurement; console.log(row([n+"px",bm.viewport.rootFontSize,bm.paragraph.fontSize,am.viewport.rootFontSize,am.paragraph.fontSize])); }
console.log("=== expanded / rail ===");
for (const [label, bn, an] of [["expanded 1920","expanded-1920","expanded-fluid-1920"],["rail on 1920","rail-on-1920","rail-on-fluid-1920"]]) {
  const bm=by(b,bn).measurement, am=by(a,an).measurement;
  console.log(row([label,"before area="+bm.readingAreaWidth.toFixed(2),"before wrapper="+bm.wrapper.width.toFixed(2),"after area="+am.readingAreaWidth.toFixed(2),"after wrapper="+am.wrapper.width.toFixed(2),"after p="+am.paragraph.fontSize]));
}
console.log("=== resize / drag ===");
console.log("before resize: " + b.liveResize.map(s=>s.viewport.width+"x"+s.viewport.height+":"+s.measurement.wrapper.width.toFixed(2)).join(", "));
console.log("after resize: " + a.liveResize.map(s=>s.viewport.width+"x"+s.viewport.height+":"+s.measurement.wrapper.width.toFixed(2)).join(", "));
console.log("before drag: area " + b.liveDrag.before.readingAreaWidth.toFixed(2) + "->" + b.liveDrag.after.readingAreaWidth.toFixed(2) + " wrapper " + b.liveDrag.before.wrapper.width.toFixed(2) + "->" + b.liveDrag.after.wrapper.width.toFixed(2));
console.log("after drag: area " + a.liveDrag.before.readingAreaWidth.toFixed(2) + "->" + a.liveDrag.after.readingAreaWidth.toFixed(2) + " wrapper " + a.liveDrag.before.wrapper.width.toFixed(2) + "->" + a.liveDrag.after.wrapper.width.toFixed(2));
console.log("after assertions: " + a.assertions.filter(x=>x.ok).length + "/" + a.assertions.length);
console.log("after overflow probe: " + JSON.stringify(a.overflowProbe));
console.log("after image/table/iframe: " + JSON.stringify({images: by(a,"fluid-default-1920").measurement.images.map(i=>({src:i.src.split("/").pop(),w:i.width,h:i.height})), table: by(a,"fluid-default-1920").measurement.table, iframe: by(a,"fluid-default-1920").measurement.iframe}));
console.log("after small: " + JSON.stringify({small: by(a,"small-800x600").measurement.wrapper.width, mobile: by(a,"mobile-390x844").measurement.wrapper.width, smallOverflow: by(a,"small-800x600").measurement.readerHorizontalOverflow, mobileOverflow: by(a,"mobile-390x844").measurement.readerHorizontalOverflow}));
console.log("after rail rect: " + JSON.stringify({rail: by(a,"rail-on-fluid-1920").measurement.rail, paragraphLeft: by(a,"rail-on-fluid-1920").measurement.paragraph.rect.left}));