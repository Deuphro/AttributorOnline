export function sourceIdentity(wave){
    const metadata=wave?.metadata??{}
    const id=typeof metadata.sourceWaveId==="string"&&metadata.sourceWaveId.length
        ?metadata.sourceWaveId
        :null
    const nameValue=metadata.sourceName??metadata.sourceWave??metadata.title??metadata.collection
    const name=typeof nameValue==="string"&&nameValue.length?nameValue:null
    return {
        id,
        name,
        pointIndices:Array.isArray(metadata.sourcePointIndices)?metadata.sourcePointIndices:null
    }
}

export function traceSourceInfo(trace, tracePoint){
    const metadata=trace?.wave?.metadata??{}
    const sourcePointIndices=metadata.sourcePointIndices
    const sourcePoint=Array.isArray(sourcePointIndices)
        ?sourcePointIndices[tracePoint]
        :tracePoint
    const sourcePointList=Array.isArray(sourcePoint)
        ?sourcePoint.filter(index=>Number.isInteger(index)&&index>=0)
        :Number.isInteger(sourcePoint)&&sourcePoint>=0?[sourcePoint]:[]
    const identity=sourceIdentity(trace?.wave)
    const pointWaveId=metadata.sourceWaveIds?.[tracePoint]
    return {
        sourceWaveId:typeof pointWaveId==="string"&&pointWaveId.length?pointWaveId:identity.id??undefined,
        sourceWaveTitle:identity.name??trace?.title,
        ...(sourcePointList.length===1?{sourcePointIndex:sourcePointList[0]}:{}),
        ...(sourcePointList.length>1?{sourcePointIndices:sourcePointList}:{}),
        formulaKey:metadata.formulaKeys?.[tracePoint]
    }
}

export function matchingTracePoints(traces, info){
    const matches=[]
    const sourcePointSet=new Set([
        ...(Number.isInteger(info.sourcePointIndex)?[info.sourcePointIndex]:[]),
        ...(Array.isArray(info.sourcePointIndices)?info.sourcePointIndices.filter(Number.isInteger):[])
    ])
    if(typeof info.sourceWaveId==="string"&&sourcePointSet.size){
        for(const trace of traces??[]){
            const metadata=trace.wave?.metadata??{}
            if(Array.isArray(metadata.sourceWaveIds)){
                for(let pointIndex=0;pointIndex<metadata.sourceWaveIds.length;pointIndex++){
                    if(metadata.sourceWaveIds[pointIndex]===info.sourceWaveId){
                        matches.push({trace,pointIndex})
                    }
                }
                continue
            }
            if(metadata.sourceWaveId!==info.sourceWaveId) continue
            const sourcePointIndices=metadata.sourcePointIndices
            if(Array.isArray(sourcePointIndices)){
                for(let pointIndex=0;pointIndex<sourcePointIndices.length;pointIndex++){
                    const pointSource=Array.isArray(sourcePointIndices[pointIndex])
                        ?sourcePointIndices[pointIndex]
                        :[sourcePointIndices[pointIndex]]
                    if(pointSource.some(index=>sourcePointSet.has(index))){
                        matches.push({trace,pointIndex})
                    }
                }
            }else{
                for(const pointIndex of sourcePointSet){
                    if(pointIndex>=0&&pointIndex<(trace.wave?.dims?.[0]??0)){
                        matches.push({trace,pointIndex})
                    }
                }
            }
        }
    }
    if(!matches.length&&typeof info.sourceWaveId!=="string"&&typeof info.sourceWaveTitle==="string"&&sourcePointSet.size){
        const titleMatches=[]
        for(const trace of traces??[]){
            const metadata=trace.wave?.metadata??{}
            const sourceTitle=sourceIdentity(trace.wave).name??trace.title
            if(sourceTitle!==info.sourceWaveTitle) continue
            const sourcePointIndices=metadata.sourcePointIndices
            if(Array.isArray(sourcePointIndices)){
                for(let pointIndex=0;pointIndex<sourcePointIndices.length;pointIndex++){
                    const pointSource=Array.isArray(sourcePointIndices[pointIndex])
                        ?sourcePointIndices[pointIndex]
                        :[sourcePointIndices[pointIndex]]
                    if(pointSource.some(index=>sourcePointSet.has(index))) titleMatches.push({trace,pointIndex})
                }
            }else{
                for(const pointIndex of sourcePointSet){
                    if(pointIndex>=0&&pointIndex<(trace.wave?.dims?.[0]??0)) titleMatches.push({trace,pointIndex})
                }
            }
        }
        const matchingTraceIds=new Set(titleMatches.map(match=>match.trace.id))
        if(matchingTraceIds.size===1){
            console.warn("[plotPointSync] Fallback to sourceWaveTitle matching — consider adding sourceWaveId to wave metadata",{sourceWaveTitle:info.sourceWaveTitle,matches:titleMatches.length})
            matches.push(...titleMatches)
        }
    }
    const formulaKeys=new Set()
    if(typeof info.formulaKey==="string"&&info.formulaKey.length) formulaKeys.add(info.formulaKey)
    for(const key of Array.isArray(info.formulaKeys)?info.formulaKeys:[]){
        if(typeof key==="string"&&key.length) formulaKeys.add(key)
    }
    if(formulaKeys.size){
        for(const trace of traces??[]){
            const metadata=trace.wave?.metadata??{}
            if(typeof info.sourceWaveId==="string"&&metadata.sourceWaveId!==info.sourceWaveId) continue
            if(typeof info.sourceWaveId!=="string"&&typeof info.sourceWaveTitle==="string"){
                const sourceTitle=sourceIdentity(trace.wave).name??trace.title
                if(sourceTitle!==info.sourceWaveTitle) continue
            }
            const traceFormulaKeys=metadata.formulaKeys
            if(!Array.isArray(traceFormulaKeys)) continue
            for(let pointIndex=0;pointIndex<traceFormulaKeys.length;pointIndex++){
                if(formulaKeys.has(traceFormulaKeys[pointIndex])
                    &&!matches.some(match=>match.trace===trace&&match.pointIndex===pointIndex)){
                    matches.push({trace,pointIndex})
                }
            }
        }
    }
    if(matches.length) return matches
    const trace=traces?.find(candidate=>candidate.id===info.traceId)
    const pointIndex=info.tracePoint??info.pointIndex
    if(trace&&Number.isInteger(pointIndex)&&pointIndex>=0&&pointIndex<(trace.wave?.dims?.[0]??0)){
        return [{trace,pointIndex}]
    }
    return []
}

export function pointCoordinates(graph, trace, pointIndex, fallbackX, fallbackY){
    const coordinates=graph?.readPickValue?.(trace,pointIndex)
    if(coordinates&&Number.isFinite(coordinates.x)&&Number.isFinite(coordinates.y)){
        return coordinates
    }
    const wave=trace?.wave
    const count=wave?.dims?.[0]
    if(wave?.core&&Number.isInteger(pointIndex)&&pointIndex>=0&&pointIndex<count){
        return {x:wave.core[pointIndex],y:wave.core[count+pointIndex]}
    }
    return {x:fallbackX,y:fallbackY}
}

export function syncGraphPin(graph, info){
    if(!graph) return
    let changed=false
    for(const {trace,pointIndex} of matchingTracePoints(graph.traces,info)){
        const {x,y}=pointCoordinates(graph,trace,pointIndex,info.x,info.y)
        const existing=graph.pickPins.find(pin=>pin.traceId===trace.id&&pin.tracePoint===pointIndex)
        if(info.added){
            if(!existing){
                graph.addPickPin({trace,tracePoint:pointIndex,x,y,px:0,py:0})
                changed=true
            }else{
                existing.x=x
                existing.y=y
                changed=true
            }
        }else if(existing){
            graph.removePickPin(existing)
            changed=true
        }
    }
    if(!changed) return
    // Reposition pins using the CURRENT scales without touching axis domains.
    // drawGraph() would re-run autoDomain() and reset the x-axis bounds — fatal
    // in Van Krevelen mode where autoDomain is forced on and domain is nulled
    // (FormulaCollectionNode.js:2557-2560). Pinning does not change the data,
    // so the axes must stay stable. syncPickOverlay() exists on Plot2DWebGL
    // (used by FormulaCollectionNode); fall back to drawGraph() only for the
    // plain SVG Plot2D which lacks it.
    if(graph.syncPickOverlay){
        graph.syncPickOverlay()
    }else{
        graph.drawGraph?.()
    }
}

export function isMassXAxis(trace){
    const label=String(trace?.wave?.labels?.[0]??"").trim().toLowerCase()
    return ["m/z","mz","mass","mass (da)","mass (m/z)"].includes(label)
}
