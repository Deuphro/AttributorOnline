import {test} from "node:test"
import assert from "node:assert/strict"
import {readFileSync} from "node:fs"
import {methodBody} from "./sourceBody.mjs"
import {SOCKET,socketCompatible} from "./socketTypes.js"

const flowSource=readFileSync(new URL("./flow/Flow.js",import.meta.url),"utf8")
const canLink=new Function(
    "socketCompatible",
    `return function({source,sourceIndex=0,target,targetIndex=0}={}){${methodBody(flowSource,"canLink")}}`
)(socketCompatible)

test("Attribution output 0 only connects to the presenter's attribution input",()=>{
    const source={
        outputs:[[],[]],
        outputTypes:[SOCKET.FORMULA_COLLECTION,SOCKET.FORMULA_COLLECTION]
    }
    const target={
        inputs:[[],[]],
        inputTypes:[SOCKET.WAVE,SOCKET.FORMULA_COLLECTION]
    }
    const flow={
        nodeSet:new Set([source,target]),
        linkList:[],
        reaches:()=>false
    }

    assert.equal(canLink.call(flow,{source,sourceIndex:0,target,targetIndex:0}),false)
    assert.equal(canLink.call(flow,{source,sourceIndex:0,target,targetIndex:1}),true)
})
