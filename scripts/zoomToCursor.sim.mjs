/* Validation ad hoc — zoom to cursor. Replays the update() correction with a
   real THREE camera and checks the invariant that matters: the WORLD POINT W
   that was under the cursor on the pivot plane must still project at the
   cursor NDC after the zoom. The two branches mirror Plot3DWebGL's update()
   exactly: perspective uses (d−d')·tan, ortho uses world half-extent·(1−1/s).
   Not committed: a scratch proof, kept only to run from the repo root. */
import * as THREE from "../resources/vendor/three.module.js"

const TOL=1e-6

function project(camera,point){
    const v=new THREE.Vector3(point.x,point.y,point.z).project(camera)
    return {x:v.x,y:v.y}
}
function vec(point){ return new THREE.Vector3(point.x,point.y,point.z) }

function placeCamera(camera,{d,theta,phi,target,pan}){
    camera.position.setFromSpherical(new THREE.Spherical(d,phi,theta))
        .add(vec(target)).add(vec(pan))
    camera.lookAt(vec(target).add(vec(pan)))
    camera.updateMatrixWorld()
    return vec(target).add(vec(pan))   // the pivot
}

function zoomAndPin({factory,d,theta,phi,target,pan,s,nx,ny,isOrtho,orthoRef}){
    const cam=factory()
    const pivot=placeCamera(cam,{d,theta,phi,target,pan})
    cam.updateMatrixWorld()
    const right=new THREE.Vector3().setFromMatrixColumn(cam.matrix,0)
    const up=new THREE.Vector3().setFromMatrixColumn(cam.matrix,1)
    const tanHalf=Math.tan(THREE.MathUtils.degToRad(45)/2)   // PerspectiveCamera fov 45
    const aspect=16/9
    const dNew=d*s
    let W=null
    let delta=vec({x:0,y:0,z:0})
    if(isOrtho){
        /* The pinned world point: in ortho the cursor sits nx half-widths and
           ny half-heights away from the pivot, whatever the depth. */
        const zoom=orthoRef/d
        const halfW=((cam.right-cam.left)/2)/Math.max(zoom,1e-6)
        const halfH=((cam.top-cam.bottom)/2)/Math.max(zoom,1e-6)
        const t=1-dNew/Math.max(d,1e-12)
        W=vec(pivot).addScaledVector(right,nx*halfW).addScaledVector(up,ny*halfH)
        delta.addScaledVector(right,nx*halfW*t)
        delta.addScaledVector(up,ny*halfH*t)
    }else{
        /* The world point under the cursor, on the plane through the pivot
           perpendicular to the view, at depth d. This is what must stay pinned. */
        const travel=d-dNew
        W=vec(pivot).addScaledVector(right,nx*tanHalf*aspect*d).addScaledVector(up,ny*tanHalf*d)
        delta.addScaledVector(right,nx*tanHalf*aspect*travel)
        delta.addScaledVector(up,ny*tanHalf*travel)
    }
    const panNew=vec(pan).add(delta)
    placeCamera(cam,{d:dNew,theta,phi,target,pan:panNew})
    if(isOrtho){ cam.zoom=orthoRef/dNew; cam.updateProjectionMatrix() }
    const p=project(cam,W)
    return {x:p.x,y:p.y,err:Math.max(Math.abs(p.x-nx),Math.abs(p.y-ny))}
}
function perspectiveFactory(){
    const cam=new THREE.PerspectiveCamera(45,16/9,0.01,1000)
    placeCamera(cam,{d:4,theta:Math.PI/4,phi:Math.PI/3,target:{x:0,y:0,z:0},pan:{x:0,y:0,z:0}})
    return cam
}
function orthoFactory(){
    const cam=new THREE.OrthographicCamera(-16/9,16/9,1,-1,0.01,1000)
    placeCamera(cam,{d:4,theta:Math.PI/4,phi:Math.PI/3,target:{x:0,y:0,z:0},pan:{x:0,y:0,z:0}})
    return cam
}

const target={x:0,y:0,z:0}
const pan={x:0,y:0,z:0}
let worst=0
for(const s of [0.8,1.5]){
    for(const [nx,ny] of [[0.30,0.40],[-0.62,-0.41],[0.9,-0.9],[0,0]]){
        const r=zoomAndPin({factory:perspectiveFactory,d:4,theta:Math.PI/4,phi:Math.PI/3,target,pan,s,nx,ny,isOrtho:false})
        worst=Math.max(worst,r.err)
        console.log(`persp s=${s} cursor=(${nx},${ny}) -> (${r.x.toFixed(4)},${r.y.toFixed(4)}) err=${r.err.toExponential(2)} ${r.err<TOL?"OK":"FAIL"}`)
        const o=zoomAndPin({factory:orthoFactory,d:4,theta:Math.PI/4,phi:Math.PI/3,target,pan,s,nx,ny,isOrtho:true,orthoRef:4})
        worst=Math.max(worst,o.err)
        console.log(`ortho s=${s} cursor=(${nx},${ny}) -> (${o.x.toFixed(4)},${o.y.toFixed(4)}) err=${o.err.toExponential(2)} ${o.err<TOL?"OK":"FAIL"}`)
    }
}
console.log(worst<TOL?"SIMULATION PASSED":"SIMULATION FAILED")
process.exit(worst<TOL?0:1)


