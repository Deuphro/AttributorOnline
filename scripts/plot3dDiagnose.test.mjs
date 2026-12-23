/* -------------------------------------------------------------------------
   Test — node scripts/plot3dDiagnose.test.mjs

   `Plot3DWebGL.diagnose()` exists because a black surface names nothing. Every
   value it reports is one whose wrongness silently produces black pixels and
   zero console output — lights missing from the scene, vertexColors off, a
   camera outside its own far plane, a container with no box. Each one is a
   plausible cause and each one throws nothing, so guessing costs a round trip
   per attempt.

   This checks the diagnostic itself: that it reports every one of those fields
   rather than a subset, because a diagnostic which quietly omits the actual
   cause is worse than none — it looks like an answer.
   ------------------------------------------------------------------------- */
import {readFileSync} from "fs"
import {methodBody} from "./sourceBody.mjs"
import {fileURLToPath} from "url"
import {dirname, join} from "path"

const here=dirname(fileURLToPath(import.meta.url))
const source=readFileSync(join(here,"ui/Plot3DWebGL.js"),"utf8")

let passed=0
const failures=[]
const test=(name,fn)=>{
    try{ fn(); passed++; console.log(`  ok   ${name}`) }
    catch(e){ failures.push(name); console.log(`  FAIL ${name}\n       ${e.message}`) }
}
const ok=(value,msg)=>{ if(!value) throw new Error(msg??"expected a truthy value") }


const body=source.slice(source.indexOf("    diagnose(){"))
ok(body.length>0,"diagnose() not found in Plot3DWebGL.js")

test("the diagnostic names every silent cause of a black surface",()=>{
    /* Lights first: a MeshPhongMaterial with no light in the scene renders
       PURE BLACK and throws nothing. That was the whole of the "noir sur fond
       noir" report, and it is invisible from the outside. */
    for(const field of ["lightsInScene","objectsInScene"]){
        ok(body.includes(field),`diagnose() must report ${field}`)
    }
    ok(/isLight/.test(body),
        "diagnose() must actually walk the scene for lights, not report a constant")
})

test("it reports the material, which is where a lost vertexColors hides",()=>{
    for(const field of ["vertexColors","material","side","opacity"]){
        ok(body.includes(field),`diagnose() must report ${field}`)
    }
})

test("it reports the geometry that produced the vertices",()=>{
    /* firstColor is the decisive one: if the ramp came back as [0,0,0] the
       colormap is at fault, and if the positions are [NaN,...] the wave is. */
    ok(body.includes("firstColor"),"diagnose() must report the first vertex COLOUR")
    ok(body.includes("firstPosition"),"diagnose() must report the first vertex POSITION")
    ok(/boundingSphere/.test(body),
        "diagnose() must report the bounding sphere: a degenerate one frustum-culls the object away, silently")
    ok(/hasIndex/.test(body),"diagnose() must report whether the mesh is indexed")
})

test("it reports the two boxes, which disagree often",()=>{
    /* canvas (the GL backing store) and clientBox (the CSS box). A container
       that was display:none at construction leaves the first at the 300x150
       default while the second reads 0, and nothing ever says so. */
    ok(/canvas/.test(body)&&/clientWidth/.test(body),
        "diagnose() must report both the GL canvas size and the CSS box")
})

test("it reports the camera, whose far plane silently swallows the scene",()=>{
    ok(/camera/.test(body))
    ok(/near/.test(body)&&/far/.test(body),
        "diagnose() must report the near/far planes: a surface beyond `far` is not drawn and not reported")
})

test("it must not throw when the plot has nothing in it",()=>{
    /* A diagnostic that throws on an empty plot is useless exactly when it is
       most needed — the first draw, before anything has been set. */
    ok(/\?\?0|\?\[/.test(body)||/length\?\s*\?/.test(body)||/\|\|\s*\[\]/.test(body),
        "diagnose() must tolerate an empty scene rather than throwing on it")
})

test("the depth range follows the framing distance, not a constant",()=>{
    /* THE THIRD OF THE SAME FAMILY, and the one that actually hid the scene.
       The camera was built with near = depth/100 out of a 2000-unit budget, so
       near = 20. A Hough surface on [-1,1]^2 framed at ~4 units therefore sat
       ENTIRELY INSIDE THE NEAR PLANE: clipped, silently, not drawn at all. It
       only appeared once the camera was dragged far enough back to clear 20 —
       small, and long after the user had stopped expecting it. A near plane
       that is too far away never warns; the object is simply not there. */
    const gl=readFileSync(join(here,"plot3d-gl.js"),"utf8")
    const ctor=gl.slice(gl.indexOf("new THREE.PerspectiveCamera"))
    ok(!/depth\/100/.test(ctor),
        "the camera must not take its near plane from a fixed depth budget: it clips unit-sized scenes whole")
    ok(/setDepthRange\(distance\)/.test(gl),
        "GLSceneLayer must expose setDepthRange(): the scene scale is not knowable at construction")
    const range=gl.slice(gl.indexOf("    setDepthRange(distance){"))
    ok(/distance\*0\.01/.test(range),
        "near must be a fraction of the distance, so zooming out does not lose the near plane")
    ok(/distance\*100/.test(range),
        "far must scale too, or a distant view silently loses its far plane")

    /* And the layer must actually be told: a method nobody calls is the same
       as no method. */
    ok(/onDistance/.test(source),
        "the controls must report their distance, or setDepthRange() is never called")
    ok(/onDistance:distance=>this\.glLayer\?\.setDepthRange\(distance\)/.test(source),
        "and the distance must reach the layer")
})

test("the zoom limits are relative to the framed box",()=>{
    /* The same bug at the other end. maxDistance used to be a flat 80: fine
       for a [-1,1] Hough grid, and nowhere near enough for a calibration
       surface over m/z in the hundreds, where frame() asks for size*1.6 and
       was silently clamped. The scene then framed at a fraction of its own
       size and came out a speck. */
    const frame=source.slice(source.indexOf("    frame(box,{resetAngles"))
    ok(/this\.minDistance=size\*/.test(frame),
        "frame() must set minDistance from the box size")
    ok(/this\.maxDistance=size\*/.test(frame),
        "frame() must set maxDistance from the box size, or a large scene is clamped to a constant")
    ok(frame.indexOf("this.maxDistance=size*")<frame.indexOf("this._distance=size*"),
        "the limits must be set BEFORE the distance, or the very first frame is clamped by the old ones")
})

test("the canvas composites over the panel, it does not paint its own",()=>{
    /* Opaque black here made a plot-shaped hole in a grey application — and it
       is also why "noir sur fond noir" gave nothing to compare the surface
       against. GLTraceLayer has been transparent all along (plot2d-gl.js:425)
       for exactly this reason: the canvas sits behind the D3/SVG overlay inside
       a themed panel. */
    const gl=readFileSync(join(here,"plot3d-gl.js"),"utf8")
    ok(/setClearColor\(background,\s*backgroundAlpha\)/.test(gl),
        "the clear colour must be applied with its alpha, not forced opaque")
    ok(/backgroundAlpha:0/.test(gl),
        "the default alpha must be 0: transparent, like the 2D layer")
    ok(/new GLSceneLayer\(canvas,[\s\S]{0,400}backgroundAlpha:this\.renderOptions\.backgroundAlpha/.test(source),
        "and Plot3DWebGL must pass it through")
})

test("CalibrationNode alternates BOTH boxes, not just the one being opened",()=>{
    /* The two containers are two grid rows: the 2D one holds `1fr`, the 3D one
       an `auto` strip below it. Showing only the 3D left the 2D at full height
       and crushed the 3D into the leftover — which does not read as "the 3D is
       missing", it reads as "the 3D is one axis label wide", which is exactly
       what was reported. A pair of views that alternate must alternate BOTH
       sides of the swap. */
    const calib=readFileSync(join(here,"nodes/CalibrationNode.js"),"utf8")
    const body=methodBody(calib,"update3DSurface")
    ok(/surfaceHost\.style\.display=wanted\?"block":"none"/.test(body),
        "the 3D box must follow the flag")
    ok(/graphContainer\.style\.display=wanted\?"none":"block"/.test(body),
        "and the 2D box must be hidden when the 3D is shown: one row is 1fr, the other an auto strip")
    ok(/this\.graphContainer=CE\(/.test(calib),
        "the 2D container must be kept on the instance, or the swap has nothing to toggle")
})

test("each axis is mapped onto its own side of a BOX, the cube by default",()=>{
    /* THE CAUSE of "one axis label and no surface" in CalibrationNode.
       Its error surface runs over m/z in the hundreds and INTENSITY in the
       millions, with an error in ppm barely a unit wide. In world units that
       box is 100 x 1e7 x 1: the m/z and error edges project to a few pixels,
       the per-axis guard drops them, and the surface degenerates to a sheet
       seen edge-on. The guard only hid the symptom.

       So the camera frames a box and each axis is stretched onto its own
       side. The LABELS keep data units — the reader still sees 104.3 and 4.2 —
       which is what makes this a mapping rather than a distortion of the data.
       The box is the cube [-1,1]^3 unless a caller stretches an axis through
       `boxExtent`: the cascade cube asks for it so every group slice keeps
       the same visible thickness as every repeat-index column. */
    ok(/WORLD_MIN=-1/.test(source)&&/WORLD_MAX=1/.test(source),
        "the default world well must remain the cube: the data lives in units, the world does not")
    ok(/this\.boxExtent=\{x:1,y:1,z:1\}/.test(source),
        "boxExtent must default to the cube, so no existing plot changes shape")
    const bounds=methodBody(source,"computeBounds",source.indexOf("export class Plot3DWebGL"))
    ok(/_axisWorld/.test(bounds)&&/linear\(bounds\.xMin,bounds\.xMax,e\.x\)/.test(bounds)
        &&/linear\(bounds\.zMin,bounds\.zMax,e\.z\)/.test(bounds),
        "computeBounds() must build one data->world mapper PER AXIS, through that axis' extent")
    for(const builder of ["buildSurface","buildScatter","buildSegments"]){
        const body=methodBody(source,builder,source.indexOf("export class Plot3DWebGL"))
        ok(/world\.x\(/.test(body)&&/world\.y\(/.test(body),
            `${builder}() must map x and y through the per-axis mappers, or it draws in raw units`)
    }
    const box=source.slice(source.indexOf("    drawBox(svg,bounds"),source.indexOf("    drawTicks(svg,bounds"))
    ok(/worldBox\(\)/.test(box)&&!/bounds\.xMin/.test(box),
        "the box edges must follow the per-axis extents (worldBox), never the raw data bounds")
    const ticks=source.slice(source.indexOf("    drawTicks(svg,bounds"))
    ok(/world\[axis\.key\]\(value\)/.test(ticks),
        "ticks must be POSITIONED in world units but LABELLED with the data value")
})

test("the box edges are clipped at the near plane instead of exploding behind the camera",()=>{
    const box=source.slice(source.indexOf("    drawBox(svg,bounds"),source.indexOf("    drawRules(svg"))
    ok(/a\.behind&&b\.behind/.test(box),
        "an edge behind the camera on both ends must be skipped")
    ok(/a\.behind\|\|b\.behind/.test(box),
        "an edge crossing the near plane must be clipped, not projected with a negative w")
    ok(/matrixWorldInverse/.test(box)&&/projectionMatrix/.test(box),
        "the clipped endpoint must be computed in camera space and projected through the same camera")
    ok(/camera\.near/.test(box),
        "the clipping plane must be the camera's own near plane")
})

test("scatter point size is in PIXELS, not world units",()=>{
    /* With sizeAttenuation on, Three computes
       `gl_PointSize = size * (canvasHeight/2) / -mvPosition.z`: `size` is then
       a WORLD size. At size 4, three units away, on a 600 px canvas, that is
       4*300/3 = 400 PIXELS PER POINT — so a handful of reference points drew a
       handful of 400 px squares, and the result was a white plane across the
       plot with the surface behind it.

       It reads as a rendering fault rather than as a unit error, which is why
       it is worth a test. Pixels also match the 2D layer, whose marker sizes
       are pixels, so `size` means the same thing in both plots. */
    const gl=readFileSync(join(here,"plot3d-gl.js"),"utf8")
    const scatter=gl.slice(gl.indexOf("export function scatterMaterial"))
    ok(/sizeAttenuation:false/.test(scatter),
        "scatterMaterial() must use sizeAttenuation:false, or `size` is a world size and the points are enormous")
    ok(!/sizeAttenuation:true/.test(scatter),
        "sizeAttenuation:true is the default that produced the white plane")
})

test("the three axes pick their edges without landing on each other",()=>{
    /* Each axis choosing its own longest edge is not enough: two axes can each
       own their longest edge and still project to the same patch of screen,
       which prints two labels on top of each other — "m/z" and "error (ppm)"
       were landing together at the top left. "Longest" says nothing about
       separation, so the score has to know what the other axes already took. */
    const ticks=source.slice(source.indexOf("    drawTicks(svg,bounds"))
    ok(/const chosen=\[\]/.test(ticks),
        "drawTicks() must remember where the axes already are")
    ok(/crowding/.test(ticks),
        "and must score a candidate against them: length alone cannot separate two labels")
    ok(!/if\(!best\|\|length>best\.length\)/.test(ticks),
        "it must not simply take the longest edge per axis")
})

test("the camera frames the BOX (worldBox), never the data extents",()=>{
    /* THE REGRESSION THIS CAUGHT. Framing on `this.bounds` was correct while
       the world WAS the data, and broke the moment each axis was mapped onto
       its own side of the world box: a calibration surface spans 1e7 in
       intensity, so frame() placed the camera 1.6e7 units away from an object
       two units across — which draws nothing at all. The per-axis mapping was
       half a change; this was the other half, and it took a round trip to see.

       The framed box is per-instance: `worldBox()` derives it from
       `boxExtent`, so the cube stays the default and a stretched cascade pavé
       frames its own extents — a plot whose box changed must not keep the
       zoom of the old one either. */
    ok(/worldBox\(\)\s*\{\s*\n\s*const e=this\.boxExtent/.test(source),
        "worldBox() must derive the framed box from the per-axis extents")
    ok(/boxKey!==this\._lastBoxKey/.test(source),
        "drawGraph() must re-frame the new box, or a stretch leaves the old zoom on the scene")
    const frames=source.match(/controls\.frame\([^)]*\)/g)||[]
    /* Every call must frame the box. The COUNT is not the invariant — the
       perspective/orthographic swap frames too — so this only refuses a
       frame() that was never wired up at all. */
    ok(frames.length>=3,`expected at least three frame() calls, found ${frames.length}`)
    for(const call of frames){
        ok(/worldBox\(\)/.test(call),
            `the camera must frame the per-axis box, not a fixed constant: ${call}`)
        ok(!/this\.bounds/.test(call),
            `frame() on this.bounds places the camera at the data scale: ${call}`)
    }
})

test("the wheel zooms an ORTHOGRAPHIC camera, where the distance cannot",()=>{
    /* THE BUG THIS CAUGHT. update() positioned the camera from a spherical
       distance and nothing else. On a perspective camera that is a zoom,
       because the frustum shrinks as the camera backs off. On an
       orthographic camera there is no perspective divide at all: the frustum
       is fixed, the only magnification is camera.zoom, and the wheel rendered
       a BIT-IDENTICAL picture on every notch. Not a weak zoom — an absent
       one, and one that looks like a broken mouse rather than a missing line.

       The distance stays the single zoom quantity, so minDistance/maxDistance
       still bound it and getAngles() still round-trips it, but it has to be
       projected onto camera.zoom. `_orthoReference` is the distance frame()
       established, which is what makes zoom 1 mean "the framing you asked
       for" instead of "whatever distance the constructor happened to hold". */
    /* update() and frame() live in OrbitPanControls, ABOVE the plot class, so
       `after` is left at 0 on purpose: passing the class offset would search
       past the only definitions there are. */
    const update=methodBody(source,"update")
    ok(/isOrthographicCamera/.test(update),
        "update() must treat the orthographic camera differently")
    const at=update.search(/camera\.zoom\s*=/)
    ok(at>0,"update() must write camera.zoom: the frustum alone cannot zoom")
    ok(/_orthoReference/.test(update.slice(at,at+200)),
        "the zoom must be the framed distance over the current distance")
    ok(/updateProjectionMatrix\(\)/.test(update.slice(at,at+200)),
        "a new camera.zoom needs its projection matrix rebuilt")
    const frame=methodBody(source,"frame")
    ok(/_orthoReference\s*=/.test(frame),
        "frame() is what establishes the framing, so it establishes zoom 1")
})

test("a left-drag ends in update(), or it does nothing at all",()=>{
    /* THE BUG THIS CAUGHT. `_onPointerMove` accumulated the deltas and never
       consumed them: update() was reached only from the wheel and from frame().
       The drag piled up deltas that nothing applied, so the scene did not
       move — and the symptom was nothing anyone would guess at, because the
       WHEEL appeared to zoom *and to rotate*: its single update() finally
       applied a large accumulated delta (12 %, under the damping that was
       still in place) while also changing the distance. "Drag does nothing,
       wheel spins it" reads like a camera bug, not a missing call. */
    const move=source.slice(source.indexOf("    _onPointerMove(e){"))
    const end=move.indexOf("    _onPointerUp(e){")
    const body=move.slice(0,end>0?end:move.length)
    ok(body.includes("this.update()"),
        "_onPointerMove must call update(): accumulating a delta nothing consumes is a drag that does nothing")
    const wheel=source.slice(source.indexOf("    _onWheel(e){"),source.indexOf("    update(){"))
    ok(wheel.includes("this.update()"),"_onWheel must call update() too")
})

test("there is no damping left half-wired",()=>{
    /* Damping applies a FRACTION of the accumulated delta per update() and
       keeps the rest — which only works if update() runs on every frame until
       the deltas decay. That is a permanent loop, and this plot renders ON
       DEMAND: an idle surface must cost nothing. So the delta is applied whole
       and zeroed, and the field is gone rather than left as a setting that
       silently does nothing. */
    ok(!/this\.damping/.test(source),
        "the damping field is still there but unused: a dead setting is worse than none")
    const update=source.slice(source.indexOf("    update(){"))
    const body=update.slice(0,update.indexOf("\n    }"))
    ok(/this\._deltaTheta=0/.test(body),
        "update() must zero the deltas it applied, or the next gesture inherits them")
    ok(!/dampingFactor|\*this\.damping/.test(body),
        "update() must apply the delta whole, not a fraction of it")
})

test("a face index is halved before it is read as a grid cell",()=>{
    /* TWO triangles per cell: buildSurface pushes `a,c,b, b,c,d` for each one.
       faceIndex therefore runs over 2*(nx-1)*(ny-1) while cells run over
       (nx-1)*(ny-1), so reading one as the other walked iy to twice the last
       row and getZ() returned undefined past the end of the attribute —
       "can't access property 'toPrecision', z is undefined", from a rAF
       callback whose stack points nowhere near the arithmetic. It only
       happened on SOME cells, which is why it looked arbitrary: the first
       triangle of each cell landed in range. */
    const build=methodBody(source,"buildSurface",source.indexOf("export class Plot3DWebGL"))
    const triangles=(build.match(/indices\.push\(/g)||[]).length
    ok(triangles===1&&build.includes("a,c,b, b,c,d"),
        "buildSurface must emit exactly two triangles per cell, which is the premise of the halving")
    const pick=source.slice(source.indexOf("    requestPick(){"))
    ok(/Math\.floor\(hit\.faceIndex\/2\)/.test(pick),
        "requestPick() must divide the face index by two to get a cell")
    /* The guard, not the variable name: the crash WAS this call. `z` is no
       longer the raw attribute — it is mapped back to data units first, so the
       check has to sit on whatever reaches toPrecision(). The formatting moved
       into hoverLabel(), so THAT is where the guard now has to be: the invariant
       is about the value, not about which method it sits in. */
    const label=methodBody(source,"hoverLabel",source.indexOf("export class Plot3DWebGL"))
    ok(/Number\.isFinite\(value\)\?value\.toPrecision/.test(label),
        "and must not call toPrecision() on a value it has not checked: the crash was exactly that")
    ok(/toPrecision\(\d\)/.test(label),
        "and with enough digits to tell two smoothed cells apart: four showed neighbours identical")
    ok(/dataZ/.test(pick),
        "the tooltip must report DATA units: the buffer holds the world z, and a 12.5 ppm error labelled -0.42 is a lie")
    ok(/Number\.isFinite\(dataZ\)/.test(pick),
        "and only ask for a label at all once the mapped value is finite")
})

test("the orbit must redraw BOTH layers",()=>{
    /* The bug this caught: onChange asked for a WebGL frame only. The box, the
       twelve edges and the three sets of ticks live in the SVG overlay in
       WORLD coordinates — project() runs them through the camera, so they
       rotate with the scene, but only if the overlay is rebuilt. Asking for
       one layer alone left the box frozen in the middle of an orbiting
       surface, which reads to the user as "the drag does nothing". */
    const install=source.slice(source.indexOf("    installEvents(){"))
    const onChange=install.slice(install.indexOf("onChange:"),install.indexOf("onChange:")+400)
    ok(/requestFrame/.test(onChange),"the orbit must redraw the WebGL layer")
    ok(/requestOverlay/.test(onChange),
        "the orbit must ALSO redraw the SVG overlay, or the box stays frozen while the surface turns")
})

test("the overlay redraw is coalesced and cancelled on dispose",()=>{
    /* An orbit fires onChange on every pointermove; rebuilding the edges and
       the ticks per event is wasted work on a drag. */
    ok(/requestOverlay\(\)\s*\{\s*\n\s*if\(this\._overlayFrame/.test(source),
        "requestOverlay() must coalesce through a single pending frame")
    ok(source.includes("this._overlayFrame=null"),
        "the pending overlay frame must be reset, or a second call is a no-op forever")
    ok(/for\(const frame of \[[^\]]*_overlayFrame/.test(source),
        "dispose() must cancel the pending overlay frame")
})

console.log(`\n${passed} passed, ${failures.length} failed`)
if(failures.length){
    process.exitCode=1
}
