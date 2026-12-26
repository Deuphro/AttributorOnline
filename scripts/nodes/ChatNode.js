import {Node} from "../core/index.js"
import {Dialog} from "../ui/Dialog.js"
import {CE,stylize} from "../util.js"
import {exportSkeleton} from "../sessionStore.js"
import {OrbiSpinner} from "../app/Spinners.js"

export class ChatNode extends Node{
    constructor(title,origin,destinationFlow,position={x:180,y:10}){
        super(title,[],[],origin,destinationFlow,position)
        this.status="floating"
        /* What the user typed, kept apart from the live connection:
           `parameters` is what a session stores, and this.socket is what this
           visit owns. Serialising a live WebSocket would put a connection
           object in the session file. */
        this.parameters.url=""
        this.parameters.nick=""
        this.parameters.room=""
        /* The server hands out a session id at connect and keeps the private
           rooms keyed by it. It belongs to the browser, not to the visit, so
           it is serialised: without it a reloaded session would come back and
           find its own private room "privée". */
        this.parameters.sessionId=""
        this.socket=null
        /* The backoff is exponential, as in the prototype, and CAPPED: a server
           that is down must not leave a retry loop running in a background tab
           for the rest of the session. */
        this.reconnectAttempt=0
        this.maxReconnectAttempts=10
        this.reconnectTimer=null
        this.dialog=null
        /* Agent mode: pending proposals from the AI, keyed by the server's
           proposal id. Each entry holds the action and args the bridge will
           run once the user clicks "Exécuter". */
        this.agentProposals=new Map()
        /* BYOK ("bring your own key"): the user's own endpoint+model+key. The
           KEY is deliberately NOT part of `parameters` — parameters land in
           the session file — it lives in localStorage under its own key and is
           never displayed again (spec D5). Only the switch and the harmless
           endpoint/model are serialised. */
        this.parameters.byok={enabled:false,baseUrl:"",model:""}
        this._byokRuntime=null
        /* The transient "thinking" line (OrbiSpinner) shown while the AI is
           working — in a room AND in the direct-BYOK mode. A single slot: a new
           turn replaces the previous indicator instead of stacking. */
        this._thinkingLine=null
    }
    /* The URL to dial: what the user typed, or the page's own host.

       Deriving it from the page is what makes the prototype work with no setup
       on the same host, and the choice of wss on https is not cosmetic — a
       secure page may not open an insecure socket, and the browser refuses it
       with an error nobody reads. The field stays editable for every other
       case, rather than the host being hard-coded and working on exactly one
       machine. */
    effectiveUrl(){
        if(this.parameters.url?.trim()){
            return this.parameters.url.trim()
        }
        const protocol=location.protocol==="https:"?"wss:":"ws:"
        return `${protocol}//${location.host}`
    }
    registered(e){
        const {channel,registrationName,label,caster}=e.detail.msg
        if(caster!==this||this.dialog){
            return
        }
        /* A Dialog, like every graph: the chat can be dragged, folded and
           closed with the same gestures as the rest. It is NOT an Accordion —
           a chat that collapsed when the panel scrolled past would be
           unusable, and the side panels are where the field toggles live. */
        this.dialog=new Dialog(label,this.origin,this.origin.botContent[0])
        /* Chat window must not be closable via the dismiss button —
           the only way to leave is deleting the ChatNode itself,
           which properly tears down the WebSocket and timers. */
        this.dialog.DOMelt.dismisser.remove()
        stylize(this.dialog.DOMelt.window,{
            top:"0%",
            right:"0%",
            width:"25%",
            height:"100%"
        })
        channel.register(`${registrationName}:chat`,this.dialog,`${label} chat`)
        this.render()
        this.connect()
    }
    render(){
        const content=this.dialog.DOMelt.content
        content.replaceChildren()
        stylize(content,{
            display:"grid",
            //a row for the connection bar, one for the log, one for the input
            "grid-template-rows":"auto minmax(0,1fr) auto",
            height:"100%",
            minHeight:"0",
            overflow:"hidden",
            padding:"4px",
            gap:"4px"
        })
        /* --- the bar: where we are, and whether we are connected ---------- */
        this.statusLabel=CE("div",{className:"chat-status"},["Not connected"])
        //a field per setting, each writing straight to `parameters`: no apply
        //button, because a chat that needs confirming before it remembers your
        //nick is a chat you use twice
        const urlField=CE("input",{
            type:"text",
            value:this.parameters.url,
            placeholder:"ws://host — empty means this page",
            title:"WebSocket URL of the chat server. Leave empty to use this page's own host."
        },[])
        urlField.addEventListener("change",()=>{
            this.parameters.url=urlField.value.trim()
        })
        const nickField=CE("input",{
            type:"text",size:8,
            value:this.parameters.nick,
            placeholder:"nick",
            title:"The name you post under"
        },[])
        nickField.addEventListener("change",()=>{
            this.parameters.nick=nickField.value.trim()
        })
        const roomField=CE("input",{
            type:"text",size:8,
            value:this.parameters.room,
            placeholder:"room",
            title:"The room to join. Leave empty to see the list of rooms."
        },[])
        roomField.addEventListener("change",()=>{
            this.parameters.room=roomField.value.trim()
        })
        const joinButton=CE("button",{type:"button"},["Join"])
        joinButton.addEventListener("click",()=>{
            //a full reconnect, not a re-join: the URL or the nick may have
            //changed, and the old socket is pointed at the wrong place
            this.disconnect()
            this.reconnectAttempt=0
            this.connect()
        })
        const createButton=CE("button",{type:"button"},["Create"])
        createButton.title="Create the room named in the room field, then join it"
        createButton.addEventListener("click",()=>{
            this.requestCreate(false)
        })
        /* The private room: created hidden, owned by this browser, and it comes
           with its own AI. The user types a name in the room field exactly as
           for a normal room — the difference is that nobody else ever sees it
           in the list, and leaving it kills the AI and erases the conversation. */
        const privateButton=CE("button",{type:"button",className:"private-ai"},["New private AI"])
        privateButton.title="Create a hidden room with its own AI, visible only to you"
        privateButton.addEventListener("click",()=>{
            this.requestCreate(true)
        })
        const leaveButton=CE("button",{type:"button"},["Leave"])
        leaveButton.title="Leave the room. If the AI was alone, it is shut down and the conversation erased."
        leaveButton.addEventListener("click",()=>{
            if(this.parameters.room.trim()){
                this.transmit({type:"leave_room"})
            }
        })
        this.leaveButton=leaveButton
        const shareButton=CE("button",{type:"button",className:"share-flow"},["Share Flow"])
        shareButton.title="Send your current flow/session to everyone in the room"
        shareButton.addEventListener("click",()=>{
            this.shareFlow()
        })
        this.shareButton=shareButton
        /* BYOK toggle: shows its own config row. Kept small in the bar — it is
           a switch, not a form. The row itself carries endpoint/model/key. */
        const byokButton=CE("button",{type:"button",className:"byok-toggle"},["Direct AI"])
        byokButton.title="Talk to your own LLM endpoint through the server relay (BYOK). Your key is never stored or logged."
        byokButton.addEventListener("click",()=>{
            this.toggleByokPanel(byokButton)
        })
        this.byokButton=byokButton
        const bar=CE("div",{className:"chat-bar"},[
            this.statusLabel,urlField,nickField,roomField,
            joinButton,createButton,privateButton,leaveButton,shareButton,byokButton
        ])
        /* --- the BYOK configuration row (hidden until "Direct AI") ---------- */
        this.byokPanel=CE("div",{className:"chat-byok"},[])
        this.byokPanel.style.display="none"
        this.byokEndpointField=CE("input",{
            type:"text",
            value:this.parameters.byok?.baseUrl??"",
            placeholder:"https://api.openai.com/v1 — or http://localhost:11434/v1",
            title:"Base URL of an OpenAI-compatible endpoint"
        },[])
        this.byokEndpointField.addEventListener("change",()=>{
            this.parameters.byok.baseUrl=this.byokEndpointField.value.trim()
        })
        this.byokModelField=CE("input",{
            type:"text",
            value:this.parameters.byok?.model??"",
            placeholder:"model (e.g. gpt-4o-mini)",
            title:"Model name, as the endpoint knows it"
        },[])
        this.byokModelField.addEventListener("change",()=>{
            this.parameters.byok.model=this.byokModelField.value.trim()
        })
        /* The key field is type=password and NEVER repopulated from storage:
           whatever was saved stays invisible, this box only sets a new value. */
        this.byokKeyField=CE("input",{
            type:"password",
            value:"",
            placeholder:"sk-… (key)",
            title:"Your API key. Stored only in this browser (localStorage), never in the session file, never sent to this server."
        },[])
        this.byokKeyField.addEventListener("change",()=>{
            if(this.byokKeyField.value.trim()){
                this.storeByokKey(this.byokKeyField.value.trim())
                this.byokKeyField.value=""
            }
        })
        this.byokEnableButton=CE("button",{type:"button",className:"byok-enable"},["Enable"])
        this.byokEnableButton.addEventListener("click",()=>{
            if(this.byokActive()){ this.disableByok() }
            else{ this.enableByok() }
        })
        const byokHint=CE("div",{className:"byok-hint"},[
            "Your messages go through the server, which relays them to your endpoint (any /v1). Your key is never stored or logged."
        ])
        this.byokPanel.append(
            this.byokEndpointField,this.byokModelField,this.byokKeyField,
            this.byokEnableButton,byokHint
        )
        /* --- the log ------------------------------------------------------- */
        this.log=CE("div",{className:"chat-log"},[])
        /* --- the input ----------------------------------------------------- */
        this.inputField=CE("input",{
            type:"text",
            placeholder:"Your message...   (Enter to send)",
            maxLength:500
        },[])
        this.inputField.addEventListener("keydown",(event)=>{
            if(event.key!=="Enter"){
                return
            }
            /* Enter POSTS and never inserts a newline: the box is one line
               tall and Enter is the only way to send. Without preventDefault
               the key would also reach whatever form encloses the dialog. */
            event.preventDefault()
            this.send()
        })
        content.append(bar,this.byokPanel,this.log,this.inputField)
    }
    append(text,className=""){
        if(!this.log){
            return
        }
        const line=CE("div",{className:`chat-line ${className}`},[])
        /* The prototype builds its lines with innerHTML, which would let
           anyone in the room inject markup into this page. Here the text goes
           in as TEXT, always: a chat room is untrusted input, and the only
           thing that changes is a CSS class we chose ourselves. */
        line.textContent=text
        this.log.appendChild(line)
        //stick to the bottom, the way a log reads
        this.log.scrollTop=this.log.scrollHeight
    }
    /* A transient "thinking" line while the AI works. Begining again replaces
       the previous one instead of stacking; `endThinking` folds it away. The
       OrbiSpinner is the app's own orbitrap-style animation (App.js uses the
       very same class for its long computations). */
    beginThinking(label="AItributor is thinking…"){
        if(this._thinkingLine){
            this._thinkingLine.remove()
        }
        this._chatBusy=true
        if(this.inputField){
            this.inputField.disabled=true
        }
        const line=CE("div",{className:"chat-line thinking"},[])
        line.append(new OrbiSpinner(32,16),CE("span",{},[label]))
        this.log.appendChild(line)
        this.log.scrollTop=this.log.scrollHeight
        this._thinkingLine=line
    }
    endThinking(){
        if(!this._thinkingLine){
            this._chatBusy=false
            if(this.inputField){
                this.inputField.disabled=false
            }
            return
        }
        this._thinkingLine.remove()
        this._thinkingLine=null
        this._chatBusy=false
        if(this.inputField){
            this.inputField.disabled=false
        }
    }
    /* Sources returned by the doc-aware AI: shown as a collapsible block under
       the answer so the user can verify what the model was given. */
    renderSources(sources){
        if(!this.log || !sources.length) return;
        const block=CE("div",{className:"chat-sources"},[])
        const toggle=CE("button",{type:"button",className:"sources-toggle"},[
            `Sources (${sources.length})`
        ])
        const panel=CE("div",{className:"sources-panel"},[])
        panel.style.display="none"
        for(const src of sources){
            const item=CE("div",{className:"source-item"},[])
            const parts=[]
            if(src.node){
                parts.push(`Node: ${src.node}`)
            }
            if(src.title){
                parts.push(src.title)
            }
            if(src.coverage){
                parts.push(`couverture ${src.coverage}%`)
            }
            item.textContent=parts.join(" — ")
            if(src.anchor){
                item.title=`Open in FRONTPAGE: ${src.anchor}`
                item.style.cursor="pointer"
                item.addEventListener("click",()=>{
                    window.open(`${location.origin}/FRONTPAGE/index.html${src.anchor}`,'_blank')
                })
            }
            panel.appendChild(item)
        }
        toggle.addEventListener("click",()=>{
            const open=panel.style.display!=="none"
            panel.style.display=open?"none":"block"
            toggle.textContent=open?`Sources (${sources.length})`:`Masquer les sources`
        })
        block.append(toggle,panel)
        this.log.appendChild(block)
        this.log.scrollTop=this.log.scrollHeight
    }
    setStatus(text,connected){
        if(this.statusLabel){
            this.statusLabel.textContent=text
        }
        /* The node's own colour follows the connection, so the FIELD says the
           chat is down even when the chat window is hidden behind something
           else. */
        this.status=connected?"resolved":"floating"
    }
    /* A proposal card in the log: the summary the bot wrote, and the two
       buttons that are the whole consent mechanism. Nothing runs until the
       user clicks. */
    renderAgentProposal({id,action,args={},summary=""}){
        if(!this.log||!id||!action){
            return
        }
        const id_=String(id)
        const card=CE("div",{className:"chat-line agent-proposal"},[])
        card.dataset.proposalId=id_
        const label=CE("div",{className:"agent-proposal-summary"},[
            summary||`${action} ${JSON.stringify(args)}`
        ])
        const run=CE("button",{type:"button",className:"agent-run"},["▶ Run"])
        run.title="Run this action on the flow"
        const refuse=CE("button",{type:"button",className:"agent-refuse"},["✕ Reject"])
        refuse.title="Do not run it and tell the assistant"
        this.agentProposals.set(id_,{action,args})
        run.addEventListener("click",()=>{
            run.disabled=true
            refuse.disabled=true
            this.executeAgentAction(id_,action,args)
        })
        refuse.addEventListener("click",()=>{
            this.agentProposals.delete(id_)
            this.transmit({type:"agent_command",id:id_,approved:false,result:null})
            this.append("Action rejected.","system")
            card.remove()
        })
        card.append(label,refuse,run)
        this.log.appendChild(card)
        this.log.scrollTop=this.log.scrollHeight
    }
    /* Run ONE approved action through the AgentBridge, then send the outcome
       (success or error) back to the server so the bot's loop can continue. */
    async executeAgentAction(id,action,args){
        const bridge=globalThis.AgentBridge
        let result
        try{
            if(!bridge||typeof bridge[action]!=="function"){
                result={ok:false,error:`Action "${action}" is not available in this browser`}
            }else{
                result=await bridge[action](args)
            }
        }catch(error){
            result={ok:false,error:String(error?.message??error)}
        }
        if(!this.agentProposals.has(id)){
            return
        }
        this.agentProposals.delete(id)
        if(result?.ok===false){
            this.append(`Action failed: ${result.error}`,"system")
        }else{
            this.append("Action executed.","system")
        }
        this.transmit({type:"agent_command",id,approved:true,result:result??{ok:true}})
    }
    /* ---- BYOK: the user's own endpoint, dialled from this page ------------ */
    /* The key is stored under its own localStorage key, apart from the session
       file: parameters (endpoint/model/switch) are serialised, the secret is
       not. See D5 in the spec. */
    storedByokKey(){
        try{
            return window.localStorage.getItem("attributor.byok.key.v1")??""
        }catch{
            return ""
        }
    }
    storeByokKey(key){
        try{
            window.localStorage.setItem("attributor.byok.key.v1",String(key).trim())
        }catch{
            /* storage can be off (private mode) — the user will type the key
               each time instead of having it remembered */
        }
    }
    byokActive(){
        return Boolean(
            this.parameters.byok?.enabled &&
            this.parameters.byok?.baseUrl &&
            this.parameters.byok?.model &&
            this.storedByokKey()
        )
    }
    toggleByokPanel(button){
        const open=this.byokPanel.style.display==="none"
        this.byokPanel.style.display=open?"grid":"none"
        button.textContent=open?"Direct AI ▾":"Direct AI"
        this.refreshByokPanel()
    }
    refreshByokPanel(){
        if(this.byokEnableButton){
            this.byokEnableButton.textContent=this.byokActive()?"Disable":"Enable"
        }
    }
    enableByok(){
        const endpoint=this.byokEndpointField.value.trim()
        const model=this.byokModelField.value.trim()
        const key=this.byokKeyField.value.trim()
        if(!endpoint){
            this.append("Enter the endpoint URL first (e.g. https://api.openai.com/v1).","system")
            return
        }
        if(!model){
            this.append("Enter the model name first (e.g. gpt-4o-mini).","system")
            return
        }
        if(!this.storedByokKey()&&!key){
            this.append("Enter your API key (sk-…).","system")
            return
        }
        if(key){
            this.storeByokKey(key)
            this.byokKeyField.value=""
        }
        this.parameters.byok.enabled=true
        this.refreshByokPanel()
        this.append("BYOK enabled: messages go through the server relay to your endpoint.","system")
    }
    disableByok(){
        this.parameters.byok.enabled=false
        this._byokRuntime=null
        this.refreshByokPanel()
        this.append("BYOK disabled: back to the room chat.","system")
    }
    /* Build the runtime lazily and cache it: one ModelClient + one history
       per ChatNode. The shared modules are the same .mjs that the server bot
       loads, so the protocol is identical in both worlds. */
    async byokRuntime(){
        if(this._byokRuntime){
            return this._byokRuntime
        }
        const b=this.parameters.byok
        const [relayClient,agentRuntime,knowledgeClient]=await Promise.all([
            import("../chat/relayClient.mjs"),
            import("../chat/agentRuntime.mjs"),
            import("../chat/knowledgeClient.mjs")
        ])
        /* La connexion passe par notre relais serveur (pas de CORS, n'importe
           quel endpoint, la clé jamais stockée). Le runtime et les cartes de
           proposition restent identiques. */
        const client=relayClient.createRelayClient({
            relayUrl:"/api/llm/relay",
            baseUrl:b.baseUrl||"",
            apiKey:this.storedByokKey(),
            model:b.model||"",
            timeoutMs:120000
        })
        const knowledge=knowledgeClient.createKnowledgeClient()
        this._byokRuntime=agentRuntime.createAgentRuntime({
            client,
            bridge:globalThis.AgentBridge,
            retrieveDocs:knowledge.retrieve
        })
        return this._byokRuntime
    }
    async sendByok(text){
        this.inputField.value=""
        const nick=this.parameters.nick.trim()||"You"
        this.append(`${nick} : ${text}`)
        this.beginThinking()
        try{
            const runtime=await this.byokRuntime()
            const result=await runtime.ask(text,{onPropose:(p)=>this.promptByokProposal(p)})
            if(!result?.answer){
                this.append("No response from the model.","system")
                return
            }
            if(result.error){
                this.append(result.answer,"system")
            }else{
                this.append(`AItributor : ${result.answer}`)
            }
            if(result.sources?.length){
                this.renderSources(result.sources)
            }
        }catch(error){
            this.append(`Error: ${error?.message??error}`,"system")
        }finally{
            this.endThinking()
        }
    }
    /* Proposal cards for the LOCAL loop. The runtime itself executes through
       AgentBridge once the user clicks; this only gathers the verdict. */
    promptByokProposal({action,args={},summary=""}){
        return new Promise((resolve)=>{
            const card=CE("div",{className:"chat-line agent-proposal"},[])
            const label=CE("div",{className:"agent-proposal-summary"},[
                summary||`${action} ${JSON.stringify(args)}`
            ])
            const run=CE("button",{type:"button",className:"agent-run"},["▶ Run"])
            run.title="Run this action on the flow"
            const refuse=CE("button",{type:"button",className:"agent-refuse"},["✕ Reject"])
            refuse.title="Do not run it and tell the assistant"
            run.addEventListener("click",()=>{
                run.disabled=true
                refuse.disabled=true
                card.remove()
                resolve(true)
            })
            refuse.addEventListener("click",()=>{
                card.remove()
                this.append("Action rejected.","system")
                resolve(false)
            })
            card.append(label,refuse,run)
            this.log.appendChild(card)
            this.log.scrollTop=this.log.scrollHeight
        })
    }
    connect(options={}){
        const nick=this.parameters.nick.trim()
        if(!nick){
            /* No nick, no connection. Asking is better than posting as
               "Anonyme", which is what the server would default to: a room
               full of anonymes is a room where nobody can tell who said what. */
            this.setStatus("A nick is required",false)
            return
        }
        const url=this.effectiveUrl()
        let socket
        try{
            socket=new WebSocket(url)
        }catch(error){
            /* A malformed URL THROWS here rather than firing onerror, and an
               uncaught throw would leave the node claiming to be connecting to
               a URL that does not exist. */
            this.setStatus(`Cannot open ${url}`,false)
            return
        }
        this.socket=socket
        this.setStatus("Connecting...",false)
        socket.addEventListener("open",()=>{
            this.reconnectAttempt=0
            if(this.pendingCreate){
                const create=this.pendingCreate
                this.pendingCreate=null
                this.createRoom(create.room,create.hidden)
                return
            }
            /* A named room is joined straight away; with no room, the server
               sends its list, which is exactly what an empty field asks for.
               Joining on open rather than on submit is what makes a restored
               session rejoin the room it was in. A pending create comes
               FIRST: auto-joining here would ask for a room that the server
               has not created yet, hence joinOnOpen:false. */
            if(options.joinOnOpen===false){
                return
            }
            if(this.parameters.room.trim()){
                this.transmit({type:"join_room",room:this.parameters.room.trim(),name:nick})
            }
        })
        socket.addEventListener("message",(event)=>{
            let data
            try{
                data=JSON.parse(event.data)
            }catch{
                //a server speaking another protocol is not a crash
                return
            }
            this.onServerMessage(data)
        })
        socket.addEventListener("close",()=>{
            this.socket=null
            this.endThinking()
            this.setStatus("Disconnected",false)
            this.scheduleReconnect()
        })
        socket.addEventListener("error",()=>{
            /* `error` is ALWAYS followed by `close`, so the retry is scheduled
               there. Handling it here as well would double the attempts and
               make the backoff mean nothing. */
            this.setStatus("Connection failed",false)
        })
    }
    /* The backoff lives here rather than inside the socket, because a server
       that REFUSES every connection still fires `close`. With no schedule of
       its own, one refused connection leaves the node dead until a reload. */
    scheduleReconnect(){
        if(this.reconnectTimer||this.reconnectAttempt>=this.maxReconnectAttempts){
            return
        }
        const delay=Math.min(1000*2**this.reconnectAttempt,30000)+Math.random()*1000
        this.reconnectAttempt++
        this.setStatus(
            `Reconnecting in ${Math.round(delay/1000)}s (${this.reconnectAttempt}/${this.maxReconnectAttempts})`,
            false
        )
        this.reconnectTimer=setTimeout(()=>{
            this.reconnectTimer=null
            this.connect()
        },delay)
    }
    /* Create-then-join in one gesture, shared by the public and the private
       button: the server answers room_created and onServerMessage joins it. If
       it already exists, join it directly. */
    requestCreate(hidden){
        const nick=this.parameters.nick.trim()
        if(!nick){
            this.append("Choose a nick first.","system")
            return
        }
        const room=this.parameters.room.trim()
        if(!room){
            this.append("Type a room name first.","system")
            return
        }
        if(!this.socket||this.socket.readyState!==WebSocket.OPEN){
            /* Remember the intent — including whether it was private — and
               reconnect: the socket has to exist before the server can be told
               to make anything. */
            this.pendingCreate={room,hidden}
            this.disconnect()
            this.reconnectAttempt=0
            this.connect({joinOnOpen:false})
            return
        }
        this.createRoom(room,hidden)
    }
    createRoom(room,hidden=false){
        const nick=this.parameters.nick.trim()
        if(!nick||!room){
            return
        }
        this.pendingJoinOnCreated=room
        this.transmit({type:"create_room",room,hidden})
    }
    onServerMessage(data){
        if(data.type==="hello"){
            /* Remembered across reloads: this id is what proves to the server
               that the private rooms in the directory below are ours. */
            this.parameters.sessionId=data.sessionId??""
            return
        }
        if(data.type==="bot_thinking"){
            /* The server's bot started working on the last message: show the
               orbitrap spinner. It is folded away by the bot's own answer. */
            this.beginThinking()
            return
        }
        if(data.type==="rooms"){
            this.renderRoomList(data.rooms??[])
            return
        }
        if(data.type==="room_created"){
            this.parameters.room=data.room
            this.pendingJoinOnCreated=null
            this.transmit({type:"join_room",room:data.room,name:this.parameters.nick.trim()})
            return
        }
        if(data.type==="room_joined"){
            this.parameters.room=data.room
            this.log?.replaceChildren()
            for(const message of data.messages??[]){
                this.append(`${message.user} : ${message.text}`)
            }
            this.setStatus(`#${data.room}${data.ai?" — IA":""}`,true)
            return
        }
        if(data.type==="room_left"){
            /* Back to the directory. The room field is emptied too: leaving a
               room and staying on its name would make the next Enter try to
               rejoin a room that a private session has just destroyed. */
            this.parameters.room=""
            this.log?.replaceChildren()
            this.endThinking()
            this.setStatus("Room left",false)
            this.append(`You left #${data.room}.`,"system")
            return
        }
        if(data.type==="users"){
            this.setStatus(`#${this.parameters.room} — ${(data.users??[]).length} connected${data.ai?" + IA":""}`,true)
            return
        }
        if(data.type==="message"){
            /* The bot's own answer folds the thinking line away; a human
               message just posts (the spinner survives until the bot speaks). */
            if(data.message?.isBot){
                this.endThinking()
            }
            const sources = data.message.sources;
            this.append(`${data.message.user} : ${data.message.text}`)
            if(sources && sources.length){
                this.renderSources(sources)
            }
            return
        }
        if(data.type==="agent_propose"){
            this.renderAgentProposal(data)
            return
        }
        if(data.type==="share_flow"){
            this.handleSharedFlow(data)
            return
        }
        if(data.type==="system"){
            this.append(data.text,"system")
            return
        }
        if(data.type==="error"){
            /* The server's own complaints go in the log: it is the only way a
               user learns that their nick was taken or the room is full. */
            this.append(data.text,"system")
            this.endThinking()
            if(this.pendingJoinOnCreated&&/already exists/.test(data.text)){
                const room=this.pendingJoinOnCreated
                this.pendingJoinOnCreated=null
                this.transmit({type:"join_room",room,name:this.parameters.nick.trim()})
            } else if(this.pendingJoinOnCreated){
                this.pendingJoinOnCreated=null
            }
        }
    }
    renderRoomList(rooms){
        if(this.parameters.room.trim()||rooms.length===0){
            return
        }
        /* Only while there is no room yet: once one is joined, the panel is a
           conversation, not a directory. */
        const list=CE("div",{className:"chat-rooms"},[])
        for(const room of rooms){
            const button=CE("button",{type:"button"},[
                `#${room.name} — ${room.users} connected${room.ai?" + IA":""}${room.mine?" (private)":""}`
            ])
            button.addEventListener("click",()=>{
                this.parameters.room=room.id
                this.transmit({type:"join_room",room:room.id,name:this.parameters.nick.trim()})
            })
            list.appendChild(button)
        }
        this.log?.replaceChildren(list)
    }
    /* The one place a frame is written, so the "am I connected" test cannot be
       forgotten at one call site and honoured at another. */
    transmit(payload){
        if(!this.socket||this.socket.readyState!==WebSocket.OPEN){
            this.append("Not connected.","system")
            return false
        }
        this.socket.send(JSON.stringify(payload))
        return true
    }
    send(){
        const text=this.inputField.value.trim()
        if(!text){
            return
        }
        if(this._chatBusy){
            this.append("Wait for the AI to finish before sending another message.","system")
            return
        }
        /* BYOK routes locally: the direct-AI mode talks to the user's own
           endpoint from this page, not to the room's server bot. */
        if(this.byokActive()){
            this.sendByok(text)
            return
        }
        if(this.transmit({type:"message",text})){
            /* Cleared ONLY on a successful send: wiping the box on a dead
               socket would throw away what the user just typed. */
            this.inputField.value=""
        }
    }
    shareFlow(){
        const app=globalThis.Attributor
        if(!app){
            this.append("No active session to share.","system")
            return
        }
        try{
            const skeleton=JSON.parse(exportSkeleton(app))
            /* Exclure les nodes "tools" (Chat, Mass Calculator) du flow
               partagé: les restaurer sur une autre session corrompt
               l'affichage (dialogs, WebSocket, tableaux d'isotopes...). */
            const TOOL_TYPES=["ChatNode","MassCalculatorNode"]
            for(const flow of skeleton.flows??[]){
                flow.nodes=flow.nodes?.filter(n=>!TOOL_TYPES.includes(n.type))
            }
            this.transmit({type:"share_flow",skeleton,from:this.parameters.nick})
            this.append("Flow shared with the room.","system")
        }catch(error){
            this.append(`Failed to share flow: ${error.message}`,"system")
            console.error("[ChatNode] shareFlow failed:",error)
        }
    }
    handleSharedFlow(data){
        const {skeleton,from}=data
        if(!skeleton){
            return
        }
        this.append(`${from} shared a flow. Click to load: `,"system")
        const loadButton=CE("button",{type:"button"},["Load Shared Flow"])
        loadButton.addEventListener("click",()=>{
            this.loadSharedFlow(skeleton)
        })
        this.log.appendChild(loadButton)
        this.log.scrollTop=this.log.scrollHeight
    }
    async loadSharedFlow(skeleton){
        try{
            const {restoreSession}=await import("../app/restoreSession.js")
            const restored=restoreSession(skeleton)
            if(restored){
                globalThis.Attributor=restored
                restored.applyPanelParameters()
                restored.applyPanelOrder()
                await restored.resolveAfterRestore()
                this.append("Shared flow loaded successfully.","system")
            }else{
                this.append("Failed to load shared flow: restore returned null.","system")
            }
        }catch(error){
            this.append(`Failed to load shared flow: ${error.message}`,"system")
            console.error("[ChatNode] loadSharedFlow failed:",error)
        }
    }
    disconnect(){
        if(this.reconnectTimer){
            clearTimeout(this.reconnectTimer)
            this.reconnectTimer=null
        }
        if(this.socket){
            /* close(), not a terminate: the server needs the close frame to
               drop the user from its room list and to tell everyone else. */
            this.socket.close()
            this.socket=null
        }
    }
    summarizeState(){
        /* The room and nick the agent addresses, and whether the chat is
           connected right now. Nothing else: the socket and the log are
           this visit's, and the session file agrees. */
        return {
            params:{
                room:this.parameters.room??null,
                nick:this.parameters.nick??null,
                byok:!!this.parameters.byok?.enabled
            },
            result:{
                connected:this.socket?this.socket.readyState===1:false
            }
        }
    }

    serializeState(){
        /* Only the three fields the user typed. The socket, the log and the
           retry counter belong to THIS visit: storing them would make the
           session file large, unserialisable, and meaningless on reload. */
        return {
            url:this.parameters.url,
            nick:this.parameters.nick,
            room:this.parameters.room,
            /* The server's per-browser id. It is what makes a private room
               still ours after a reload, so it is part of the session. */
            sessionId:this.parameters.sessionId,
            /* The BYOK switch and its harmless fields travel with the session;
               the API key never does (it lives in localStorage only). */
            byok:{
                enabled:Boolean(this.parameters.byok?.enabled),
                baseUrl:this.parameters.byok?.baseUrl??"",
                model:this.parameters.byok?.model??""
            }
        }
    }
    restoreState(state){
        if(!state){
            return
        }
        this.parameters.url=state.url??""
        this.parameters.nick=state.nick??""
        this.parameters.room=state.room??""
        this.parameters.sessionId=state.sessionId??""
        /* BYOK comes back enabled if it was: a restored chat has its endpoint
           and model filled in, and the key waiting in localStorage. The chat
           itself stays closed until the user opens it — nothing dials an
           endpoint on its own. */
        const savedByok=state.byok
        this.parameters.byok=savedByok
            ?{enabled:Boolean(savedByok.enabled),baseUrl:savedByok.baseUrl??"",model:savedByok.model??""}
            :{enabled:false,baseUrl:"",model:""}
        /* The chat is NOT reopened on a reload: a page that starts talking to a
           server on its own is a page that cannot be opened quietly. The node
           returns with its room and nick filled in, and the user presses
           Join — which is also the only moment a nick is really theirs. */
        this.status="floating"
    }
    suicide(options={}){
        /* The pending retry MUST be cleared: a node deleted with a reconnect
           scheduled would come back as a socket nobody can see or close. */
        this.disconnect()
        this.dialog?.suicide()
        super.suicide(options)
    }
}

