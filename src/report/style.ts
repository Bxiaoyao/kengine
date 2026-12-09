export const digestStyle = `
:root {
  color-scheme: light; --paper: #f4f5ef; --surface: #fff; --ink: #172720; --muted: #4d6258;
  --line: #d6e0d7; --accent: #176047; --tint: #eaf4ec; --warn: #8a4524;
  font: 16px/1.64 system-ui, "Microsoft YaHei", "PingFang SC", sans-serif;
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--paper); color: var(--ink); }
.container { width: min(76rem, 100% - 3rem); margin-inline: auto; }
.hero { border-top: .38rem solid var(--accent); border-bottom: 1px solid var(--line); background: var(--surface); }
.hero .container { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: end; gap: 1rem 2rem; padding-block: 2.5rem 2rem; }
h1, h2, h3, h4, p { margin: 0; }
h1 { font-size: clamp(1.85rem, 4vw, 3rem); line-height: 1.17; overflow-wrap: anywhere; }
h2 { font-size: 1.5rem; line-height: 1.32; margin-bottom: .8rem; }
h3 { font-size: 1.2rem; line-height: 1.4; }
h4 { font-size: .95rem; margin-top: 1rem; }
a { color: var(--accent); text-underline-offset: .15em; }
a:focus-visible, summary:focus-visible, .tab-list label:hover { outline: 2px solid var(--accent); outline-offset: 3px; }
.muted, .subline, .meta { color: var(--muted); }
.subline { margin-top: .6rem; }
.meta { font-size: .9rem; }
.run-coverage { margin-top: .25rem; }
.hero-count { margin: 0; display: flex; gap: 1.4rem; }
.hero-count div { min-width: 3rem; }
.hero-count dt { font-size: .82rem; color: var(--muted); }
.hero-count dd { margin: 0; font-size: 1.66rem; font-weight: 650; line-height: 1.3; }
.sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; border: 0; }
.tabset { margin: 0; padding: 0; border: 0; min-inline-size: 0; }
.tab-list { display: flex; flex-wrap: wrap; gap: .35rem; padding: 1rem 0 .65rem; }
.tab-list label { border: 1px solid transparent; border-radius: .55rem; padding: .5rem .75rem; cursor: pointer; color: var(--muted); font-weight: 650; }
.tab-count, .section-count { display: inline-block; min-width: 1.5em; padding-inline: .25em; text-align: center; font-size: .8em; border: 1px solid currentColor; border-radius: .35em; line-height: 1.4; }
.tab-note { margin-left: .2rem; font-size: .75rem; font-weight: 450; white-space: nowrap; }
#view-feed:checked ~ .tab-list [for="view-feed"], #view-audit:checked ~ .tab-list [for="view-audit"],
#view-claims:checked ~ .tab-list [for="view-claims"], #view-telemetry:checked ~ .tab-list [for="view-telemetry"] {
  background: var(--accent); color: #fff;
}
#view-feed:focus-visible ~ .tab-list [for="view-feed"], #view-audit:focus-visible ~ .tab-list [for="view-audit"],
#view-claims:focus-visible ~ .tab-list [for="view-claims"], #view-telemetry:focus-visible ~ .tab-list [for="view-telemetry"] {
  outline: 2px solid var(--accent); outline-offset: 3px;
}
.panel { display: none; padding-bottom: 3rem; }
#view-feed:checked ~ .panels #feed, #view-audit:checked ~ .panels #audit,
#view-claims:checked ~ .panels #claims, #view-telemetry:checked ~ .panels #telemetry { display: block; }
.report-deliverable, .audit-section h3 { margin-bottom: .65rem; }
.audit-shortcut { color: var(--accent); text-decoration: underline; text-underline-offset: .15em; cursor: pointer; margin-left: .25rem; }
.cards { display: grid; gap: 1rem; grid-template-columns: repeat(auto-fit, minmax(min(100%, 28rem), 1fr)); align-items: start; }
.card, .surface, .empty { border: 1px solid var(--line); border-radius: .75rem; background: var(--surface); padding: 1.18rem; min-width: 0; overflow-wrap: anywhere; }
.card > header { margin-bottom: 1rem; }
.card > header h3 { margin-block: .33rem; }
.eyebrow { font-size: .81rem; font-weight: 700; color: var(--accent); letter-spacing: .025em; }
.item-summary { margin-bottom: .75rem; }
.delta { background: var(--tint); border-left: 3px solid var(--accent); padding: .65rem .8rem; border-radius: 0 .35rem .35rem 0; }
.delta strong { color: var(--accent); display: block; font-size: .87rem; }
.card ul, .card ol { margin: .28rem 0; padding-left: 1.45rem; }
li + li { margin-top: .26rem; }
.card h4 + p { margin-top: .2rem; }
.evidence { margin-top: .85rem; }
.evidence blockquote { border-left: 2px solid var(--line); margin: .6rem 0; padding: .15rem .65rem; white-space: pre-wrap; }
.step-evidence { color: var(--muted); font-size: .75rem; white-space: nowrap; }
.card footer { border-top: 1px solid var(--line); margin-top: 1rem; padding-top: .55rem; }
summary { cursor: pointer; font-weight: 650; color: var(--accent); }
code, pre { font-family: "Cascadia Mono", Consolas, monospace; font-size: .85rem; }
code { background: var(--tint); border-radius: .25rem; padding: .14rem .27rem; overflow-wrap: anywhere; }
pre { background: var(--tint); padding: .65rem; white-space: pre-wrap; overflow-wrap: anywhere; }
.commands { list-style: none; padding: 0 !important; }
.tags { display: flex; align-items: start; flex-wrap: wrap; gap: .35rem; padding: 0 !important; list-style: none; }
.tags li { margin: 0; border: 1px solid var(--line); border-radius: .35rem; padding: .12rem .4rem; font-size: .87rem; }
.radar { max-width: 15rem; margin: .5rem 0 0; }
.radar svg { display: block; width: 100%; height: auto; }
.radar text { fill: var(--ink); font-size: 11px; }
.radar-grid { fill: none; stroke: #9bada2; stroke-width: 1; }
.radar-value { fill: #a1dbb8; fill-opacity: .72; stroke: var(--accent); stroke-width: 2; }
.score-list { display: grid; grid-template-columns: repeat(auto-fit, minmax(4.5rem, 1fr)); gap: .35rem; margin: .35rem 0 0; font-size: .78rem; }
.score-list div { padding: .25rem .35rem; border: 1px solid var(--line); border-radius: .35rem; }
.score-list dt { color: var(--muted); }
.score-list dd { margin: 0; font-weight: 700; font-size: 1rem; }
.score-details { margin-top: .35rem; }
.workflow { margin: .85rem 0; border: 1px solid var(--line); border-radius: .55rem; padding: .58rem; background: #f7faf7; }
.workflow figcaption { font-size: .88rem; font-weight: 650; color: var(--accent); }
.graph-scroll { overflow: auto; }
.flow-graph { display: block; margin: .35rem auto 0; }
.flow-nodes rect { fill: var(--surface); stroke: var(--accent); stroke-width: 1.4; }
.flow-nodes text { fill: var(--ink); font-size: 14px; }
.flow-edges path { fill: none; stroke: var(--accent); stroke-width: 1.5; }
.flow-edge-label { fill: var(--accent); font-size: 12px; paint-order: stroke; stroke: #f7faf7; stroke-width: 4px; stroke-linejoin: round; }
.card .flow-steps { display: flex; flex-wrap: wrap; align-items: center; margin: .35rem 0; padding: 0; list-style: none; gap: .5rem 1.25rem; }
.flow-steps li { position: relative; border-radius: .3rem; padding: .25rem .5rem; background: var(--tint); margin: 0; }
.flow-steps li + li::before { content: "→"; position: absolute; left: -1.05rem; color: var(--accent); }
.stack { display: grid; gap: .62rem; }
.surface > * + * { margin-top: .4rem; }
.audit-section + .audit-section { margin-top: .65rem; }
.notices { border-left: 3px solid #b4834b; }
.notices ul { margin-bottom: 0; padding-left: 1.4rem; }
.claim-list { margin: .4rem 0; padding-left: 1.25rem; }
.claim-approval { border-top: 1px solid var(--line); padding-top: .45rem; font-size: .87rem; }
.badges { display: flex; flex-wrap: wrap; gap: .35rem .65rem; margin-bottom: .6rem; color: var(--muted); font-size: .86rem; }
.table-wrap { overflow-x: auto; margin-top: .6rem; }
table { width: 100%; border-collapse: collapse; font-size: .86rem; }
caption { text-align: left; font-weight: 700; padding-block: .3rem; }
td, th { border-bottom: 1px solid var(--line); text-align: left; padding: .42rem .5rem; vertical-align: top; }
thead th { color: var(--muted); }
th:first-child, td:first-child { padding-left: 0; }
.audit-table-wrap { margin: 0; border: 1px solid var(--line); border-radius: .65rem; background: var(--surface); }
.audit-table-wrap:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.audit-table { min-width: 42rem; table-layout: fixed; margin: 0; }
.audit-table th, .audit-table td { padding: .52rem .65rem; overflow-wrap: anywhere; }
.audit-table thead th { background: var(--tint); color: var(--ink); }
.audit-table th:nth-child(1) { width: 19%; }
.audit-table th:nth-child(2) { width: 17%; }
.audit-table th:nth-child(3) { width: 23%; }
.audit-table tbody tr:nth-child(even) { background: #f7faf7; }
.audit-table tbody tr:last-child > * { border-bottom: 0; }
.audit-layer { color: var(--accent); font-weight: 650; }
.audit-table code { font-size: .72rem; }
.audit-text { color: var(--warn); white-space: pre-wrap; }
.audit-errors > * + * { margin-top: .55rem; }
.audit-detail summary { display: grid; grid-template-columns: 1ch minmax(0, 1fr); gap: .45rem; align-items: start; font-weight: 500; }
.audit-detail summary::-webkit-details-marker { display: none; }
.audit-detail summary::before { content: "▸"; }
.audit-detail[open] summary::before { content: "▾"; }
.audit-detail:not([open]) .audit-text { display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
.run-kpis { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: .55rem; margin: 0 0 .25rem; }
.run-kpis > div { padding: .68rem .8rem; background: var(--surface); border: 1px solid var(--line); border-top: 2px solid var(--accent); border-radius: .55rem; overflow-wrap: anywhere; }
.run-kpis dt { color: var(--muted); font-size: .82rem; }
.run-kpis dd { margin: .15rem 0 0; font-size: clamp(1.12rem, 2.5vw, 1.6rem); font-weight: 700; font-variant-numeric: tabular-nums; line-height: 1.32; }
.run-kpis .kpi-note { margin-top: .24rem; font-size: .75rem; color: var(--muted); font-weight: 500; }
.telemetry-period { padding-inline: .08rem; }
.stage-list { list-style: none; padding: 0; }
.stage-list li { display: grid; grid-template-columns: minmax(8rem, 13rem) minmax(4rem, 1fr) auto; gap: .45rem; align-items: center; font-size: .87rem; }
meter { width: 100%; accent-color: var(--accent); }
@media (max-width: 560px) {
  .container { width: min(76rem, 100% - 1.1rem); }
  .hero .container { padding-block: 1.6rem 1.2rem; }
  .tab-list { gap: .2rem; }
  .tab-list label { padding: .35rem .52rem; }
  .card, .surface, .empty { padding: .7rem; }
  .run-kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .run-kpis > div { padding: .56rem .6rem; }
  .stage-list li { grid-template-columns: minmax(6rem, auto) 1fr auto; }
}
@media print {
  body, .hero, .card, .surface { background: white; }
  .tab-list { display: none; }
  .panel { display: block !important; }
  .cards { display: block; }
  .card, .surface { break-inside: avoid; margin-bottom: .8rem; }
  .audit-table { min-width: 0; }
  .audit-table-wrap { overflow: visible; }
  .audit-detail:not([open]) .audit-text { display: block; overflow: visible; }
}
`;
