/* General formula of a quotient group: its representative composition plus the
   cumulative patterns raised to free integer multiplicities, e.g. N4H5(CH2)i. */

function countText(symbol,count){
    if(!count) return ""
    if(count===1) return symbol
    if(count>0) return `${symbol}${count}`
    return `-${symbol}${-count}`
}

function hillOrder(a,b){
    const rank=symbol=>{
        if(symbol==="C") return 0
        if(symbol==="H") return 1
        return 2
    }
    return rank(a)-rank(b)||a.localeCompare(b)
}

export function generalGroupFormula(level,group,{dimensions=[]}={}){
    const representative=group?.representative
    if(!Array.isArray(representative)) return ""
    const counts=new Map()
    dimensions.forEach((symbol,index)=>{
        const count=Number(representative[index])||0
        if(count) counts.set(symbol,count)
        else if(!counts.has(symbol)) counts.set(symbol,0)
    })
    const order=[]
    const firstFormula=group?.formulas?.[0]?.formula
    const written=firstFormula?.written
    if(written&&typeof written.keys==="function"){
        for(const element of written.keys()){
            const symbol=element?.symbol
            if(symbol&&counts.get(symbol)&&!order.includes(symbol)) order.push(symbol)
        }
    }
    for(const symbol of [...counts.keys()].filter(symbol=>counts.get(symbol)).sort(hillOrder)){
        if(!order.includes(symbol)) order.push(symbol)
    }
    const base=order.map(symbol=>countText(symbol,counts.get(symbol))).join("")
    const patterns=Array.isArray(level?.patternTexts)&&level.patternTexts.length
        ?level.patternTexts.filter(Boolean)
        :[level?.pattern].filter(Boolean)
    const names=["i","j","k","l","m","n","p","q","r","s"]
    const suffix=patterns.map((pattern,index)=>{
        const label=names[index]??`i${index+1}`
        return `(${pattern})${label}`
    }).join("")
    return `${base}${suffix}`||"?"
}
