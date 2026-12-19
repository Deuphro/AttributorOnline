# Guided demo — Capture sheet (shot list)

All screenshots are taken **by hand** in the running application, at
**1600 × 1000** if the window allows it. Drop the PNG files into
`FRONTPAGE/demo/screenshots/` with the **exact** names below, then rebuild the
walkthrough:

```sh
node FRONTPAGE/demo/generate.mjs
```

Each capture is shown at one step of the walkthrough; the annotations under
each step describe exactly what the reader should be able to point at. Keep
the scene clean: one message in the top bar, no leftover dialog covering the
flow (fold the graph dialogs back to their title bar when a shot is about the
canvas or a side panel).

| # | File (exact name) | Step | What the frame must show |
|---|-------------------|------|--------------------------|
| 1 | `01-home.png` | 01 · Application home | Fresh session: empty graph canvas in the middle, the four node menus (Data / Operation / Display / Interfaces), the empty side panels. Nothing loaded, nothing selected. |
| 2 | `02-delimited-text.png` | 02 · Select the dataset | `Delimited Text` node (Data menu) on the canvas, **selected**, resolved (green). Its side accordion visible: title of the node + the loaded file `processed_07105a.txt`, the 15,073-row source, the tags. |
| 3 | `03-peak-picking.png` | 03 · Peak Picking | `Peak Picking` node (Operation menu) wired from the source, resolved. Its accordion open on the left: the persistence diagram (birth/death), the settings (`2D` persistence, threshold), the readout. 8,377 peaks retained. |
| 4 | `04-xy-plot.png` | 04 · Visualise | The **graph dialog** of the first `XY plot` (Display menu) unfolded in the centre: the full spectrum in blue + the retained peaks in red, both traces listed in the right inspector. Source and Peak Picking visible behind. |
| 5 | `05-fkmd.png` | 05 · Derive — F-KMD | `FKMD` node (Operation menu) wired from the source, resolved. Its accordion open: the **notation `CH2`** typed in the formula field, the computed reference m/z, and the second `XY plot` it is wired to. |
| 6 | `05-fkmd-dialog.png` | 05b · F-KMD dialogue | The **graph dialog** of the second `XY plot` (the F-KMD output) unfolded in the centre: Kendrick mass axis vs. **mass defect**. 15,073 transformed points, the trace listed in the right inspector. |
| 7 | `06-attribution.png` | 06 · Branch — Attribution | `Attribution` node (Operation menu) wired **from the Peak Picking output**, resolved. Canvas view with the source, Peak Picking, first XY plot and Attribution all visible; the FeaturePlan runnning on the node. |
| 8 | `06-attribution-accordion.png` | 06b · Readout close-up | **Zoom on the left accordion** of the `Attribution` node: combining groups (CH2/NH/O/C), ionisation [H+] + charge window, tolerance 10 ppm, matches per peak, and the readout of the resolve (536 formulas, 8,377 peaks walked). |
| 9 | `06-attribution-forest.png` | 06c · Forest dialog | The **forest dialog** of the Attribution node unfolded in the centre: the network of peak vertices, homologs strung by the `CH2` brick (Δ = 14.01565), the root of each series highlighted. |
| 10 | `07-full-pipeline.png` | 07 · Full session pipeline | **Whole canvas, folded windows**: source → Peak Picking → XY plot; source → FKMD → F-KMD plot; and Peak Picking → Attribution. Six nodes laid out left-to-right / top-to-bottom, not overlapping, every dialog folded to its title bar. |

## Annotating the captures (labels on the screenshots)

The numbered labels you see on each screenshot are NOT burned into the PNG:
they are defined in `FRONTPAGE/demo/demoData.mjs`, in the `callouts` array of
each step, and positioned **in percent of the image**:

```js
callouts:[
    {x:48, y:38, dir:"E", text:"Delimited Text node — selected and resolved (green)"},
    ...
]
```

- `x` / `y` — position of the numbered dot, as a percentage of the screenshot
  size (`x:0,y:0` = top-left corner, `x:100,y:100` = bottom-right).
- `dir` — which side the text bubble opens from: `"N"`, `"S"`, `"E"` or `"W"`.
  Pick the side with room, so the bubble stays inside the frame.
- `text` — the label shown next to the dot. Keep it short; that is what makes
  the capture readable at a glance.

The values shipped below are sensible defaults based on a 1600 × 1000 frame.
If a dot lands on the wrong element, edit the `x`/`y` (or swap `dir`) and
re-run `node FRONTPAGE/demo/generate.mjs` — no screenshot needs to be
re-taken. Use the **Hide labels** button at the top of the walkthrough to see
the raw capture underneath.

## Practical reminders

- Each node's side accordion follows the **selection**: click the node once,
  then take the shot. Unfold its accordion (`parameters` tab) if it is folded.
- The graph dialogs (`XY plot`, forest) are windows: drag them to the centre,
  they capture well. Fold them (`−`) for canvas shots.
- No need to make a perfect arrangement for shots 1–8: the flow is still
  being built. Only shot 10 (the wrap-up) asks for a tidy layout.
- After replacing a PNG, regenerate the page — the text and annotations are
  already written to match these frames.
