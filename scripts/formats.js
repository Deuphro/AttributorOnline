class Data{
    constructor(title,...vectors){
        this.title=title
        this._core={}
    }
}

class Vector{
    constructor(data,label=undefined,infos=undefined){
        this.label=label
        this.data=data
        if(!infos){
            this.infos={...this.detDim(data)}
        }
    }
    detDim(iterable){
        let res={dim:[],keys:[]}
        if(!Array.isArray(iterable)){res.keys.push(Object.keys(iterable))}
        let queue=Object.values(iterable)
        let newQueue=[]
        let sonSize=0
        let sonKeys=new Set()
        res.dim.push(queue.length)
        queue=queue.filter((e)=>{return Object.values(e).length>1})
        while (queue.length){
            newQueue=[]
            sonSize=0
            sonKeys=new Set()
            for(let k of queue){
                sonSize=Math.max(sonSize,Object.values(k).length)
                if(!Array.isArray(k)){Object.keys(k).forEach((e)=>{sonKeys.add(e)})}
                for(let j of Object.values(k)){
                    if(Object.values(j).length>1){
                        newQueue.push(j)
                    }
                }
            }
            res.keys.push(Array.from(sonKeys))
            queue=[...newQueue]
            res.dim.push(sonSize)
        }
        return res
    }
}

class Wave{
    constructor(...dims){
        this.dims=[...dims]
        this.degree=this.dims.length
        this.cum=[1]
        for(let k=1;k<this.degree;k++){
            this.cum.push(this.cum[k-1]*this.dims[k-1])
        }
        for(let k=0;k<this.degree;k++){
            const value=k
            globalThis['_'+k]=new Function('...c','return c['+k+']')//(...c)=>{return c[value]}
        }
        this.size=dims.reduce((t,e)=>{return t*e},1)
        this.init()
        /*this[Symbol.iterator]=()=>{
            let res={value:undefined,index:-1}
            const limit= this.size-1
            return{next:()=>{
                if(res.index++<limit){
                    res.value=this.core[res.index]
                    return {value:res,done:false}
                }else{
                    res={value:undefined,index:-1}
                    return {done:true}
                }
                }
            }
        }*/
        this.iterables=this.generateIterables()
        this.indices={
            [Symbol.iterator]:()=>{
                let res= new Array(this.degree).fill(0)
                res[0]=-1
                res.index=-1
                const limit=this.size-1
                const tik=(cursor)=>{
                    res[cursor]++
                    if(res[cursor]==this.dims[cursor]){
                        res[cursor]=0
                        tik(cursor+1)
                    }
                    return
                }
                return{next:()=>{
                    if(res.index++<limit){
                        tik(0)
                        return {value:res,done:false}
                    }else{
                        res.fill(0)
                        res[0]=-1
                        res.index=-1
                        return {done:true}
                    }
                    }
                }
            }
        }
        this.labels=new Array(this.degree)
        this.metadata={}
        //bumped by every mutation helper: consumers that cache the core (the
        //WebGL buffer pipeline) can then know they must rebuild their buffers
        this.revision=0
    }
    static normalizeLabels(labels,fallback=["x","y"]){
        const normalized=[...fallback]
        if(Array.isArray(labels)){
            for(let k=0;k<normalized.length;k++){
                if(typeof labels[k]==="string"&&labels[k].length){
                    normalized[k]=labels[k]
                }
            }
        }
        return normalized
    }
    //Adopts the canonical Wave layout [x0..xN, y0..yN] without copying either
    //Float64Array. This is the only supported core layout for a 2D Wave.
    static fromCoordinates(x,y,metadata={},labels=["x","y"]){
        if(!(x instanceof Float64Array)||!(y instanceof Float64Array)||x.length!==y.length){
            throw new TypeError(`Wave.fromCoordinates expects equally-sized Float64Array x and y (got x=${x?.constructor?.name??typeof x}[${x?.length??"?"}], y=${y?.constructor?.name??typeof y}[${y?.length??"?"}])`)
        }
        const wave=new Wave(x.length,2)
        const core=new Float64Array(x.length*2)
        core.set(x,0); core.set(y,x.length)
        wave.core=core
        wave.labels=Wave.normalizeLabels(labels)
        wave.metadata={...metadata}
        return wave
    }
    static fromPairs(pairs,metadata={},labels=["x","y"]){
        if(!Array.isArray(pairs)){
            throw new TypeError("Wave.fromPairs expects an array of [x, y] pairs")
        }
        const wave=new Wave(pairs.length,2)
        for(let pointIndex=0;pointIndex<pairs.length;pointIndex++){
            const pair=pairs[pointIndex]
            if(!Array.isArray(pair)||pair.length<2){
                throw new TypeError(`Invalid XY pair at index ${pointIndex}`)
            }
            const x=Number(pair[0])
            const y=Number(pair[1])
            if(!Number.isFinite(x)||!Number.isFinite(y)){
                throw new TypeError(`XY pair at index ${pointIndex} must contain finite numbers`)
            }
            wave.core[wave.index(pointIndex,0)]=x
            wave.core[wave.index(pointIndex,1)]=y
        }
        wave.labels=Wave.normalizeLabels(labels)
        wave.metadata={...metadata}
        return wave
    }
    importPairs(pairs,metadata={}){
        const imported=Wave.fromPairs(pairs,metadata)
        this.dims=imported.dims
        this.degree=imported.degree
        this.cum=imported.cum
        this.size=imported.size
        this.core=imported.core
        this.iterables=imported.iterables
        this.indices=imported.indices
        this.labels=imported.labels
        this.metadata=imported.metadata
        this.revision=(this.revision??0)+1
        return this
    }
    toPairs(){
        if(this.degree!==2||this.dims[1]!==2){
            throw new TypeError("Wave.toPairs requires a Wave with dimensions [pointCount, 2]")
        }
        return Array.from({length:this.dims[0]},(_,pointIndex)=>[
            this.core[this.index(pointIndex,0)],
            this.core[this.index(pointIndex,1)]
        ])
    }
    [Symbol.iterator](){
        let res={value:undefined,index:-1}
        const limit= this.size-1
        return{next:()=>{
            if(res.index++<limit){
                res.value=this.core[res.index]
                return {value:res,done:false}
            }else{
                res={value:undefined,index:-1}
                return {done:true}
            }
            }
        }
    }
    index(...coords){
        let res=coords[0]
        for(let k=1;k<this.degree;k++){
            res+=coords[k]*this.cum[k]
        }
        return res
    }
    coords(index){
        const n=this.degree
        let res=new Array(n)
        for(let j=0;j<n;j++){
            res[j]=(Math.floor(index/this.cum[j])%this.dims[j])
        }
        return res
    }
    init(){
        this.core=new Float64Array(this.size)
    }
    forEach(fn){
        for(let k=0;k<this.size;k++){
            fn(this.core[k],k,this.core)
        }
    }
    set fill(v){
        this.core.fill(v)
        this.revision=(this.revision??0)+1
    }
    //call it after writing core in place (a wasm kernel filling the buffer,
    //a worker streaming into it, …): the cached buffers are then refreshed
    touch(){
        this.revision=(this.revision??0)+1
        return this
    }
    valueAt(...coords){
        let res=0
        res=coords[0]
        for(let k=1;k<this.degree;k++){
            res+=coords[k]*this.cum[k]
        }
        return this.core[res]
    }
    explicitIterators(fnct,...cleanIterables){
        let iterables=(cleanIterables.length ? [...cleanIterables] : [...this.iterables])
        let iterators=[]
        const regenIterator=(iterable)=>{return iterable[Symbol.iterator]()}
        for(let k of iterables){iterators.push(regenIterator(k))}
        const n=iterators.length
        let coords=new Array(n)
        let cursor=0
        let count=0
        let res=0
        if(n==2){
            for(let j of iterables[1]){
                for(let l of iterables[0]){
                    this.core[l+j*this.cum[1]]=fnct(l,j)
                }
            }
        }else if(n==3){
            for(let m of iterables[2]){
                for(let j of iterables[1]){
                    for(let l of iterables[0]){
                        this.core[l+j*this.cum[1]+m*this.cum[2]]=fnct(l,j,m)
                    }
                }
            }
        }else if(n==4){
            for(let o of iterables[3]){
                for(let m of iterables[2]){
                    for(let j of iterables[1]){
                        for(let l of iterables[0]){
                            this.core[l+j*this.cum[1]+m*this.cum[2]+o*this.cum[3]]=fnct(l,j,m,o)
                        }
                    }
                }
            }
        }else{
            let index=0
            for(let k in iterators){
                res=iterators[k].next()
                coords[k]=res.value
                index+=res.value*this.cum[k]
            }
            this.core[index]=fnct(...coords)
            count++
            while (cursor!=n){
                res=iterators[cursor].next()
                if(res.done){
                    iterators[cursor]=regenIterator(iterables[cursor])
                    res=iterators[cursor].next()
                    index+=(res.value-coords[cursor])*this.cum[cursor]
                    coords[cursor]=res.value
                    cursor++
                }else{
                    index+=(res.value-coords[cursor])*this.cum[cursor]
                    coords[cursor]=res.value
                    cursor=0
                    count++
                    this.core[index]=fnct(...coords)
                }
            }
        }
        //console.log(count)
    }
    set explicitRec(fnct){
        const n=this.degree
        let coords=new Array(n)
        for(let k=0;k<n;k++){
            coords[k]=0
        }
        let count=0
        let k=0
        const o=n-1
        const rec=()=>{
            this.core[count]=fnct(...coords)
            count++
            coords[0]++
            for(k=0;k<o;k++){
                if(coords[k]==this.dims[k]){
                    coords[k]=0
                    coords[k+1]++
                }
            }
            if(count<this.size){
                rec()
            }else{
                console.log(count)
            }
        }
        return rec()
    }
    set explicit(fnct){//sets the core; fnct should be (coords)=>{return fnct(coords)}
        const n=this.degree
        const m=this.size
        const o=n-1
        let coords=new Array(n)
        if(n==2){
            let k=0
            const extdim=this.dims[1]
            const intdim=this.dims[0]
            for(let i=0;i<extdim;i++){
                for(let j=0;j<intdim;j++){
                    this.core[k]=fnct(j,i)//isFinite(fnct(j,i))?fnct(j,i):this.core[k]
                    k++
                }
            }
        } else if (n==3) {
            let k=0
            const supdim=this.dims[2]
            const extdim=this.dims[1]
            const intdim=this.dims[0]
            for(let l=0;l<supdim;l++){
                for(let i=0;i<extdim;i++){
                    for(let j=0;j<intdim;j++){
                        this.core[k]=fnct(j,i,l)
                        k++
                    }
                }
            }
        }else if(n==4){
            let k=0
            const supexdim=this.dims[3]
            const supdim=this.dims[2]
            const extdim=this.dims[1]
            const intdim=this.dims[0]
            for(let o=0;o<supexdim;o++){
                for(let l=0;l<supdim;l++){
                    for(let i=0;i<extdim;i++){
                        for(let j=0;j<intdim;j++){
                            this.core[k]=fnct(j,i,l,o)
                            k++
                        }
                    }
                }
            }
        } else {
            for(let k=0;k<n;k++){
                coords[k]=this.dims[k]-1
            }
            for(let k=m-1;k>-1;k--){
                this.core[k]=fnct(...coords)
                coords[0]--
                for(let j=0;j<o;j++){
                    if (coords[j]<0){
                        coords[j]+=this.dims[j]
                        coords[j+1]--
                    }
                }
            }
        }
    }
    extract(fnct){
        const n=this.dims.length
        const m=this.size
        const o=n-1
        let coords=new Array(n)
        let resSize=0
        let resIndx=[]
        if(n==2){
            let k=0
            const extdim=this.dims[1]
            const intdim=this.dims[0]
            for(let i=0;i<extdim;i++){
                for(let j=0;j<intdim;j++){
                    if(fnct(j,i,this.core[k])){
                        resSize++
                        resIndx.push(k)
                    }
                }
            }
        } else if (n==3){
            let k=0
            const supdim=this.dims[2]
            const extdim=this.dims[1]
            const intdim=this.dims[0]
            for(let l=0;l<supdim;l++){
                for(let i=0;i<extdim;i++){
                    for(let j=0;j<intdim;j++){
                        if(fnct(j,i,l,this.core[k])){
                            resSize++
                            resIndx.push(k)
                        }
                    }
                }
            }
        } else {
            for(let k=0;k<n;k++){
                coords[k]=this.dims[k]-1
            }
            for(let k=m-1;k>-1;k--){
                if(fnct(...coords,this.core[k])){
                    resSize++
                    resIndx.push(k)
                }
                coords[0]--
                for(let j=0;j<o;j++){
                    if (coords[j]<0){
                        coords[j]+=this.dims[j]
                        coords[j+1]--
                    }
                }
            }
        }
        let res=new Wave(resSize)
        res.explicit=(x)=>{return this.core[resIndx[resSize-1-x]]}
        return res
    }
    get implicit(){
        const lim=this.degree
        let res=[]
        const recProx=(n,target)=>{
            if(n==lim){
                return new Proxy(target,{
                    get(tegrat,prop){
                        res.push(prop)
                        //console.log(res)
                        let coordifier=new Array(n)
                        let iterables=new Array(n)
                        iterables.ranges=new Array(n)
                        let complexity=lim
                        for(let k=0;k<lim;k++){
                            if(res[k]==''){
                                coordifier[k]=(...c)=>{return c[k]}
                                iterables[k]=target.iterables[k]
                                iterables.ranges[k]=target.iterables[k].range
                            }else if (Number.isInteger(Number(res[k]))){
                                const value=Number(res[k])
                                coordifier[k]=(...c)=>{return value}
                                iterables[k]=[parseInt(res[k])]
                                iterables.ranges[k]=1
                                complexity--
                            }else{
                                // DANGER: new Function() executes arbitrary code from string.
                                // This is a security risk if wave content is user-controlled.
                                // TODO: replace with a safe math expression parser (e.g. mathjs)
                                // For now, this branch is disabled to prevent code injection.
                                /*
                                let regex=/\(((?:(?:(?:\s*[\w$]+(?:\s*=\s*.+)?\s*,)*\s*[\w$]+(?:\s*=\s*.+)?\s*,\s*)?\.{3}[\w$]+|(?:(?:\s*[\w$]+(?:\s*=\s*.+)?\s*,)*\s*[\w$]+(?:\s*=\s*.+)?)?))\)(?:\s*=>\s*)(?:(?:\{(?:return)?\s*(.*)\})|(.+))/
                                let match=regex.exec(res[k])
                                if(match){
                                    const value=new Function(match[1],'return '+(match[2]? match[2]:match[3]))
                                    //console.log(match)
                                    coordifier[k]=value
                                    iterables[k]=target.iterables[k]
                                    iterables.ranges[k]=target.iterables[k].range
                                }else{
                                    regex=/function\s*[\w$]+\s*\(((?:(?:(?:\s*[\w$]+(?:\s*=\s*.+)?\s*,)*\s*[\w$]+(?:\s*=\s*.+)?\s*,\s*)?\.{3}[\w$]+|(?:(?:\s*[\w$]+(?:\s*=\s*.+)?\s*,)*\s*[\w$]+(?:\s*=\s*.+)?)?))\n?\)\s*\{\n?\s*(?:return)\s*(.*)\s*\n?\}/
                                    match=regex.exec(res[k])
                                    if(match){
                                        const value=new Function(match[1],'return '+match[2])
                                        //console.log(match)
                                        coordifier[k]=value
                                        iterables[k]=target.iterables[k]
                                        iterables.ranges[k]=target.iterables[k].range
                                    }else{
                                        let commaSplit=res[k].split(",")
                                        let dotSplit=commaSplit.map((e)=>{return e.split(".")})
                                        let indices=new Set()
                                        for(let range of dotSplit){
                                            for(let k=parseInt(range[0]);k<parseInt(range[range.length-1])+1;k++){
                                                indices.add(k)
                                            }
                                        }
                                        iterables[k]=Array.from(indices)
                                        iterables.ranges[k]=indices.size
                                        coordifier[k]=(...c)=>{return iterables[k][c[k]]}
                                    }
                                }
                                */
                                let commaSplit=res[k].split(",")
                                let dotSplit=commaSplit.map((e)=>{return e.split(".")})
                                let indices=new Set()
                                for(let range of dotSplit){
                                    for(let k=parseInt(range[0]);k<parseInt(range[range.length-1])+1;k++){
                                        indices.add(k)
                                    }
                                }
                                 iterables[k]=Array.from(indices)
                                 iterables.ranges[k]=indices.size
                                 coordifier[k]=(...c)=>{return iterables[k][c[k]]}
                            }
                        }
                        //console.log(coordifier)
                        const modifier=(...c)=>{
                            const n=c.length
                            let res=new Array(n)
                            for(let k=0;k<n;k++){
                                res[k]=coordifier[k](...c)
                            }
                            return res
                        }
                        const outputFunc=(...coords)=>{return target.core[target.index(...modifier(...coords))]}
                        outputFunc.iterables=iterables
                        Object.defineProperty(outputFunc,'slice',{get(){
                            const res=new Wave(...this.iterables.ranges)
                            //res.explicitIterators((...c)=>{return target.core[target.index(...c)]},...this.iterables)
                            res.explicit=(...c)=>{return target.core[target.index(...modifier(...c))]}
                            return res
                        }})
                        if(complexity){
                            return outputFunc
                        }else{
                            const dummyCoord=new Array(n)
                            return outputFunc(...dummyCoord)
                        }
                    },
                    set(tegrat,prop,v){
                        res.push(prop)
                        console.log(res,v)
                        const inputType= typeof v
                        let value=0
                        switch (inputType) {
                            case "number":
                                value=()=>{return v};
                                break;
                            case "function":
                                value=v;
                                break;
                            default:
                                break;
                        }
                        let iterables=new Array(n)
                        let complexity=lim
                        for(let k=0;k<lim;k++){
                            if(res[k]==''){
                                iterables[k]=target.iterables[k]
                                complexity--
                            }else if (Number.isInteger(Number(res[k]))){
                                iterables[k]=[parseInt(res[k])]
                            }else{
                                let commaSplit=res[k].split(",")
                                let dotSplit=commaSplit.map((e)=>{return e.split(".")})
                                let indices=new Set()
                                for(let range of dotSplit){
                                    for(let k=parseInt(range[0]);k<parseInt(range[range.length-1])+1;k++){
                                        indices.add(k)
                                    }
                                }
                                iterables[k]=Array.from(indices)
                            }
                        }
                        console.log(complexity)
                        if(complexity){
                            target.explicitIterators(value,...iterables)
                        }else{
                            target.explicit=value
                        }
                        return true
                    }
                })
            }else{
                return new Proxy(target,{
                    get(tegrat,prop){
                        res.push(prop)
                        //console.log(prop,res)
                        return recProx(n+1,tegrat)
                    }
                })
            }
        }
        return recProx(1,this)
    }
    stringify(){
        return this.core.toString()
    }
    generateIterables(){
        const resu=[]
        const dims=[...this.dims]
        const makeIt=(k)=>{
            const dim=dims[k]
            let indx=0
            const res={
                range:dim,
                index:indx,
                }
            res[Symbol.iterator]=()=>{
                return{next:()=>{
                    if(indx<dim){
                        return {value:indx++,done:false}
                    }else{
                        indx=0
                        return {done:true}
                    }
                    }
                }
            }
            return res
            }
        for(let k=0;k<dims.length;k++){
            resu.push(makeIt(k))
        }
        return resu
    }
    get clone(){
        const res=new Wave(...this.dims)
        for(let k=0;k<this.size;k++){
            res.core[k]=this.core[k]
        }
        res.labels=[...this.labels]
        res.metadata={...this.metadata}
        return res
    }
    swapaxes(a,b){
        let newdims=[...this.dims]
        newdims[a]=this.dims[b]
        newdims[b]=this.dims[a]
        let output=new Wave(...newdims)
        let antecum=[...this.cum]
        antecum[a]=this.cum[b]
        antecum[b]=this.cum[a]
        let counters=new Array(this.degree).fill(0)
        let anteK=0
        const tik=(cursor)=>{
            counters[cursor]++
            anteK+=antecum[cursor]
            if(counters[cursor]==newdims[cursor]){
                anteK-=(counters[cursor]*antecum[cursor])
                counters[cursor]=0
                tik(cursor+1)
            }
            return
        }
        for(let k=0;k<this.size;k++){
            output.core[k]=this.core[anteK]
            tik(0)
        }
        return output
    }
    get transpose(){
        if(this.degree==2){
            if(this.dims[0]==this.dims[1]){
                const n=this.dims[0]
                let output=new Wave(...this.dims)
                for(let i=0;i<n;i++){
                    for(let m=0;m<n;m++){
                        output.core[i+n*m]=this.core[n*i+m]
                        //output.core[n*i+m]=this.core[i+m]
                    }
                }
                return output
            }
        }
    }
}

class Trace{
    constructor({id,title="Trace",options={}}={}){
        this.id=id??crypto.randomUUID()
        this.title=title
        this.options={
            color:"#ff0000",
            hidden:false,
            mode:"lines-between-points",
            //"gl" = WebGL canvas (massive clouds), "svg" = D3/SVG (interactive)
            layer:"gl",
            grouping:"none",
            errorBars:false,
            offset:false,
            gaps:false,
            marker:{
                shape:"circle",
                size:4,
                ...options.marker
            },
            ...options,
            line:{
                size:1,
                style:"solid",
                joinStyle:"round",
                miterLimit:10,
                capStyle:"flat",
                ...options.line
            }
        }
        if(!this.options.marker||typeof this.options.marker!=="object"){
            this.options.marker={shape:"circle",size:4}
        }
    }
}

class XYTrace extends Trace{
    constructor({id,title="XY trace",wave,options={}}={}){
        super({id,title,options})
        if(!(wave instanceof Wave)||wave.degree!==2||wave.dims[1]!==2){
            throw new TypeError("XYTrace requires a Wave with dimensions [pointCount, 2]")
        }
        this.wave=wave
    }
    get pointCount(){
        return this.wave.dims[0]
    }
    get points(){
        return this.wave.toPairs()
    }
}

/* ---------------------------------------------------------------------
   The 3D trace pair. They sit next to XYTrace on purpose: a plot owns a
   LIST of traces and a caller never asked whether the data was a curve or a
   field, so the shape lives in the trace, never in the plot.

   Both take their data as a Wave with dims [nx, ny, 3] — the grid layout
   the Rust kernels already produce and the one HoughTransformNode builds.
   SurfaceTrace reads the third column as HEIGHT on a rectilinear grid;
   Scatter3DTrace reads the same columns as POINTS and ignores the grid.
   Same carrier, two readings, and the plot does not care which it got.
   --------------------------------------------------------------------- */

class SurfaceTrace extends Trace{
    constructor({id,title="Surface",wave,options={}}={}){
        super({id,title,options})
        if(!(wave instanceof Wave)||wave.degree!==3||wave.dims[2]!==3){
            throw new TypeError("SurfaceTrace requires a Wave with dimensions [nx, ny, 3]")
        }
        this.wave=wave
        this.options={
            colormap:"viridis",
            //the height range, mapped onto [0, height]: the floor of the data
            //at the bottom of the cube, its peak at the top. null means "use
            //the data range", which is what makes a surface comparable between
            //two runs.
            heightRange:null,
            height:0.5,
            /* "linear" or "log". A vote count spans orders of magnitude, and on
               a linear scale everything under the top few percent of the range
               looks identical — a flat sheet with a needle on it. */
            scale:"linear",
            /* a DATA-units shift of the WHOLE surface along the z world axis,
               applied after the height mapping. It exists for the stacked
               surfaces of the stoichiometric rank cubes: each group's carpet
               rides its own tranche instead of all overlapping at z≈0. */
            zOffset:0,
            /* directZ replaces the height reading: the THIRD column is a raw
               z DATA coordinate, drawn through world.z() like the other two
               axes (no place(), no zOffset). The mesh becomes a VERTICAL sheet
               — the cascade fit curtain rides its group's tranche and drops to
               the floor at y=0. A flat `color` (from options.color) replaces
               the height ramp. */
            directZ:false,
            ...options
        }
    }
    get gridSize(){
        return {nx:this.wave.dims[0],ny:this.wave.dims[1]}
    }
}

class Scatter3DTrace extends Trace{
    constructor({id,title="Scatter",wave,options={}}={}){
        super({id,title,options})
        if(!(wave instanceof Wave)||wave.degree!==3||wave.dims[2]!==3){
            throw new TypeError("Scatter3DTrace requires a Wave with dimensions [nx, ny, 3]")
        }
        this.wave=wave
        this.options={
            size:3,
            color:"#88ccff",
            opacity:1,
            //a grid wave usually holds far more cells than there are visible
            //marks; a stride keeps the cloud readable without resampling
            stride:1,
            ...options
        }
    }
    get pointCount(){
        return this.wave.dims[0]*this.wave.dims[1]
    }
}

/* Straight segments in the same [nx, ny, 3] carrier as the two above, read as
   PAIRS: points 0-1 are one segment, 2-3 the next. It exists so a node can show
   a direction — a pattern vector or a displacement — without inventing a
   second overlay channel in the plot. An odd point count is allowed and its
   last point is simply left out, because the producer is the one that decides
   how many pairs it meant. */
class Segment3DTrace extends Trace{
    constructor({id,title="Segments",wave,options={}}={}){
        super({id,title,options})
        if(!(wave instanceof Wave)||wave.degree!==3||wave.dims[2]!==3){
            throw new TypeError("Segment3DTrace requires a Wave with dimensions [nx, ny, 3]")
        }
        this.wave=wave
        this.options={
            color:"#ffffff",
            opacity:0.85,
            ...options
        }
    }
    get segmentCount(){
        return Math.floor(this.wave.dims[0]*this.wave.dims[1]/2)
    }
}

function serializeFormatValue(value){
    if(value instanceof Wave){
        return {
            kind:"Wave",
            dims:[...value.dims],
            core:Array.from(value.core),
            labels:[...value.labels],
            metadata:{...value.metadata}
        }
    }
    if(value instanceof XYTrace){
        return {
            kind:"XYTrace",
            id:value.id,
            title:value.title,
            options:value.options,
            wave:serializeFormatValue(value.wave)
        }
    }
    for(const GridTrace of [SurfaceTrace,Scatter3DTrace,Segment3DTrace]){
        if(value instanceof GridTrace){
            return {
                kind:GridTrace.name,
                id:value.id,
                title:value.title,
                options:value.options,
                wave:serializeFormatValue(value.wave)
            }
        }
    }
    if(value instanceof Trace){
        return {kind:"Trace",id:value.id,title:value.title,options:value.options}
    }
    return null
}

function recreateFormatValue(value){
    if(value?.kind==="Wave"){
        const wave=new Wave(...value.dims)
        wave.core.set(value.core)
        wave.labels=[...value.labels]
        wave.metadata={...value.metadata}
        return wave
    }
    if(value?.kind==="XYTrace"){
        return new XYTrace({...value,wave:recreateFormatValue(value.wave)})
    }
    for(const GridTrace of [SurfaceTrace,Scatter3DTrace,Segment3DTrace]){
        if(value?.kind===GridTrace.name){
            return new GridTrace({...value,wave:recreateFormatValue(value.wave)})
        }
    }
    if(value?.kind==="Trace"){
        return new Trace(value)
    }
    throw new TypeError("Unsupported serialized format value")
}

export {Data,Vector,Wave,Trace,XYTrace,SurfaceTrace,Scatter3DTrace,Segment3DTrace,serializeFormatValue,recreateFormatValue}
