import {test} from "node:test"
import assert from "node:assert/strict"
import {
    compareSortValues,
    compareRowsByColumn,
    columnValue,
    isMissingSortValue,
    sortRows
} from "./tableSort.js"
import {rankTableRows,sortRankRows} from "./stoich/rankTable.js"

test("compareSortValues puts missing values last and compares numbers numerically",()=>{
    assert.equal(compareSortValues(1,2)<0,true)
    assert.equal(compareSortValues(2,10)<0,true)
    assert.equal(compareSortValues(null,1)>0,true)
    assert.equal(compareSortValues(NaN,1)>0,true)
    assert.equal(compareSortValues("b","a")>0,true)
    assert.equal(isMissingSortValue(undefined),true)
    assert.equal(isMissingSortValue(Infinity),true)
    assert.equal(isMissingSortValue(0),false)
})

test("sortRows honours direction but keeps missing values at the bottom both ways",()=>{
    const rows=[{n:2},{n:null},{n:1},{n:NaN}]
    const column={key:"n",sortValue:row=>row.n}
    assert.deepEqual(sortRows(rows,{column}).map(row=>row.n),[1,2,null,NaN])
    assert.deepEqual(sortRows(rows,{column,descending:true}).map(row=>row.n),[2,1,null,NaN])
})

test("tieBreak stabilises equal rows without being inverted by descending",()=>{
    const rows=[{value:1,id:2},{value:1,id:1},{value:2,id:3}]
    const column={key:"value"}
    const tieBreak=(left,right)=>left.id-right.id
    assert.deepEqual(sortRows(rows,{column,tieBreak}).map(row=>row.id),[1,2,3])
    assert.deepEqual(sortRows(rows,{column,descending:true,tieBreak}).map(row=>row.id),[3,1,2])
})

test("custom column.compare is inverted by descending and missing-aware sortValue is not",()=>{
    const compare=(left,right)=>left.name.localeCompare(right.name)
    const column={key:"name",compare}
    const rows=[{name:"b"},{name:"a"}]
    assert.deepEqual(sortRows(rows,{column}).map(row=>row.name),["a","b"])
    assert.deepEqual(sortRows(rows,{column,descending:true}).map(row=>row.name),["b","a"])
    assert.equal(compareRowsByColumn({name:"a"},{name:"a"},column),0)
})

test("columnValue reads the key when no sortValue is given",()=>{
    assert.equal(columnValue({x:4},{key:"x"}),4)
    assert.equal(columnValue({x:4},{key:"y"}),null)
    assert.equal(columnValue({x:4},{key:"x",sortValue:row=>row.x*2}),8)
})

test("rankTable sorting keeps the same order semantics through tableSort",()=>{
    const level={rank:1,groups:[
        {key:"g1",formulas:[{},{},{}],intensity:140,targetCount:6},
        {key:"g2",formulas:[{}],intensity:5,targetCount:1},
        {key:"g3",formulas:[{},{}],intensity:45,targetCount:3}
    ]}
    const fitByGroupKey=new Map([["g2",{model:"wesslau",error:null,parameters:{},rmse:1}]])
    const rows=rankTableRows(level,{fitByGroupKey,qualityMetric:"rmse"})
    assert.deepEqual(sortRankRows(rows,"formulaCount").map(row=>row.groupNumber),[2,3,1])
    const byMetric=sortRankRows(rows,"rmse")
    assert.equal(byMetric[0].groupNumber,2)
    assert.equal(byMetric[byMetric.length-1].fit,null)
    assert.equal(sortRankRows(rows,"rmse",true)[byMetric.length-1].fit,null,
        "unfitted rows stay last even when the column is sorted descending")
})
