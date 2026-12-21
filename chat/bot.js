/* AItributor: the Ollama brain behind a chat room.

   It used to be a whole process of its own that dialled the chat server as a
   client. That shape only works for ONE shared room: a private 1-to-1 room is
   spawned and killed as the user comes and goes, and a process per room would
   mean forking, IPC and reaping for something that is two objects and a fetch.

   So the bot is now a plain instance living inside the chat server: one for the
   public "ai" room, one per private room. `ask()` is the whole interface.

   State: Ollama's /api/chat is stateless — the conversation lives HERE, in
   `history`, and is resent on every call. That is what makes several rooms share
   one loaded model without them bleeding into each other, and it is why nothing
   has to be told to Ollama that a room exists.

   Documentation mode: when enabled, every question is searched against the
   Attributor FRONTPAGE. If nothing matches (coverage < threshold), the bot
   refuses to answer rather than hallucinate. When chunks match, they are injected
   as the ONLY source the model may use. */

const OLLAMA_URL = process.env.OLLAMA_URL || "http://localhost:11434/api/chat";
/* The endpoint is now OpenAI-compatible (/v1/chat/completions): one protocol
   for every provider, Ollama included (it exposes /v1 too). AI_BASE_URL wins;
   a bare OLLAMA_URL from the old era is converted to its /v1 twin so existing
   installs keep working untouched. */
function defaultBaseUrl() {
  if (process.env.AI_BASE_URL && String(process.env.AI_BASE_URL).trim()) {
    return process.env.AI_BASE_URL.trim();
  }
  return String(OLLAMA_URL).replace(/\/+$/, "").replace(/\/api\/chat$/, "") + "/v1";
}
const DEFAULT_BASE_URL = defaultBaseUrl();
const AI_API_KEY = process.env.AI_API_KEY || "";
const DEFAULT_MODEL = process.env.AI_MODEL || process.env.OLLAMA_MODEL || "qwen2.5-coder:3b";
const BOT_NAME = process.env.AI_BOT_NAME || "AItributor";

const { search, context } = require("./knowledge.js");
const { validateAction, summarizeAction } = require("./tools.js");
const { agentSystemPrompt, extractJson } = require("./prompts.js");

/* CompactContext vient du contrat partagé ESM (scripts/chat/agentContract.mjs),
   le même que la boucle BYOK du navigateur. Chargé de la même façon que le
   ModelClient : import dynamique + cache, tout en restant synchrone à l'usage
   dans une boucle async. */
let _compactContextPromise = null;
function compactContext(messages) {
  if (!_compactContextPromise) {
    _compactContextPromise = import("../scripts/chat/agentContract.mjs")
      .then((m) => m.compactContext)
      .catch((error) => {
        _compactContextPromise = null;
        throw error;
      });
  }
  return _compactContextPromise.then((fn) => fn(messages));
}

/* One model serves many rooms, but Ollama only runs OLLAMA_NUM_PARALLEL
   requests at a time (4 by default) and queues the rest. The queue below is
   PER BOT, so a busy public room can never make a private room wait behind it
   for longer than a single generation. */
const DEFAULT_TIMEOUT = 120000;
const MAX_HISTORY_MESSAGES = 40;
/* The agent loop may call the model many times in a row (one call per action
   proposed). A generous cap keeps a stuck model from looping forever while a
   room's queue is held open by the turn. */
const MAX_AGENT_TURNS = 12;
/* Short context guard: never grow the ever-resent agent context over this
   number of messages; the loop messages already carry the flow state. */
const MAX_AGENT_LOOP_MESSAGES = 30;

const DEFAULT_SYSTEM_PROMPT = `Tu es ${BOT_NAME}, un assistant IA spécialisé dans le code et le développement.
Tu réponds de manière concise et utile, en français.
Tu es dans un salon de chat, réponds naturellement sans trop de formatage.`;

const DOC_SYSTEM_PROMPT = `Tu es ${BOT_NAME}, l'assistant de la documentation Attributor.
Tu as accès aux extraits de documentation ci-dessous pour répondre aux questions sur Attributor.
Utilise cette documentation comme source PRINCIPALE pour les questions sur Attributor (nœuds, paramètres, workflows, etc.).
Si la documentation ne couvre PAS le point, tu PEUX répondre à partir de tes connaissances générales, mais indique-le clairement.
Ne complète jamais, n'invente jamais un paramètre, un nœud ou une fonctionnalité Attributor qui n'est pas écrit dans les extraits.
Réponds dans la langue de la question. Garde les identifiants de nœuds, noms de paramètres et noms de menus tels quels.`;

const RELAXED_DOC_SYSTEM_PROMPT = `Tu es ${BOT_NAME}, un assistant IA pour Attributor et le développement en général.
Tu as accès à la documentation Attributor (extraits ci-dessous) ET à tes connaissances générales.
Pour les questions sur Attributor : privilégie la documentation fournie. Si elle ne couvre pas le point, complète avec tes connaissances en le signalant.
Pour les autres sujets (code, science, général) : réponds normalement avec tes connaissances.
Sois concis, utile, et réponds en français.`;

class AiBot {
    constructor({name=BOT_NAME,model=DEFAULT_MODEL,baseUrl=DEFAULT_BASE_URL,apiKey=AI_API_KEY,systemPrompt=DEFAULT_SYSTEM_PROMPT,timeout=DEFAULT_TIMEOUT,useDocs=false,strictDocs=false}={}){
        this.name=name
        this.model=model
        this.baseUrl=baseUrl
        this.apiKey=apiKey
        this.baseSystemPrompt=systemPrompt
        this.timeout=timeout
        this.useDocs=useDocs
        this.strictDocs=strictDocs
        this.history=[]
        /* One ModelClient per bot, built lazily: it is loaded from the shared
           ESM (scripts/chat/modelClient.mjs) so the browser BYOK mode and the
           server rooms speak the exact same protocol. */
        this._clientPromise=null
        /* Serialises this bot's own calls. Two messages typed in the same
           second must not produce two answers racing to be appended in the
           order they finished rather than the order they were asked. */
        this.queue=Promise.resolve()
        this.destroyed=false
    }
    /* Load the shared ModelClient once per bot. The ESM lives in scripts/chat
       (it is also what the browser uses for BYOK), so Node loads it through a
       dynamic import — a promise cache makes the many concurrent room turns
       share a single construction. */
    client(){
        if(this._clientPromise){
            return this._clientPromise
        }
        this._clientPromise=import("../scripts/chat/modelClient.mjs")
            .then((m)=>m.createModelClient({
                baseUrl:this.baseUrl,
                apiKey:this.apiKey,
                model:this.model,
                timeoutMs:this.timeout,
                maxTokens:600
            }))
            .catch((error)=>{
                this._clientPromise=null
                throw error
            })
        return this._clientPromise
    }
    /* The conversation as Ollama wants it, trimmed so a long chat cannot grow
       the prompt until the context window overflows. */
    ollamaMessages(){
        let sys
        if(this.useDocs){
            sys = this.strictDocs ? DOC_SYSTEM_PROMPT : RELAXED_DOC_SYSTEM_PROMPT
        }else{
            sys = this.baseSystemPrompt
        }
        return [
            {role:"system",content:sys},
            ...this.history.slice(-MAX_HISTORY_MESSAGES)
        ]
    }
    /* Ask the model something. Resolves with { answer, sources } or null if
       the bot was killed while the request was in flight. */
    async ask(text){
        const question=String(text||"").trim()
        if(!question||this.destroyed){
            return { answer: null, sources: null }
        }
        let docContext = null;
        let sources = null;
        let docsFound = false;
        if(this.useDocs){
            const results = search(question);
            if(results){
                docsFound = true;
                docContext = context(results, question);
                sources = results.map(r => ({
                    node: r.chunk.node,
                    title: r.chunk.title,
                    anchor: r.chunk.anchor,
                    coverage: Math.round(r.coverage * 100)
                }));
            }
        }
        let finalQuestion
        if(docContext){
            finalQuestion = `${docContext}\n\nQuestion : ${question}`
        }else if(this.useDocs && this.strictDocs){
            // Strict mode: refuse if no docs match
            return { answer: "La documentation Attributor ne couvre pas ce point.", sources: null };
        }else{
            // Relaxed mode or no docs mode: just ask the question
            finalQuestion = question
        }
        /* The queue is chained, not awaited in a loop: several messages can be
           waiting and each still resolves with its own answer. */
        const run=this.queue.then(()=>this.callOllama(finalQuestion))
        this.queue=run.catch(()=>null)
        const answer = await run;
        return { answer, sources };
    }
    async callOllama(question){
        this.history.push({role:"user",content:question})
        let answer=null
        try{
            const client=await this.client()
            const response=await client.chat({
                messages:this.ollamaMessages(),
                jsonMode:false
            })
            answer=(response?.content||"").trim()||null
            if(answer){
                this.history.push({role:"assistant",content:answer})
            }
        }catch(error){
            /* The answer is dropped but the user turn stays: Ollama/endpoint
               failures are presented to the room as-is, and a retry is a new
               question on top of the same conversation. */
            throw error
        }
        if(this.destroyed){
            /* The room was closed while Ollama was thinking. The answer is
               dropped and the turn is rolled back, so a bot that is brought
               back for the same room does not replay a conversation nobody
               ever saw. */
            this.history.pop()
            return null
        }
        return answer
    }
    /* --- agent loop ------------------------------------------------------- */
    /* One generation WITHOUT touching `history`: the agent loop resends its
       whole working set every turn, and only the final answer is committed to
       the conversation. */
    async callGenerate(messages){
        const client=await this.client()
        try{
            const response=await client.chat({
                messages,
                jsonMode:true
            })
            return (response?.content||"").trim()||null
        }catch(error){
            throw error
        }
    }
    /* The agentic entry point: the model is asked, turn by turn, to come back
       with a JSON object — either one action to propose, or a final answer.
       Each proposed action is validated (chat/tools.js), submitted to the user
       for approval through the `propose` callback the server supplies, and the
       outcome is fed back to the model. The loop is capped so a derailed model
       cannot hold the room's queue forever. */
    async askAgent(question,{propose=null}={}){
        const asked=String(question||"").trim()
        if(this.destroyed||!asked){
            return {answer:null,sources:null}
        }
        let system=agentSystemPrompt(this.name)
        if(this.useDocs){
            const results=search(asked)
            if(results){
                system=`${system}\n\nExtraits de documentation (utilise-les quand la question touche ces modules):\n${context(results,asked)}`
            }
        }
        /* Serialise through the same per-bot queue as ask(): two agent turns
           in the same room must not interleave their working sets. */
        const run=this.queue.then(()=>this.agentLoop(asked,system,propose))
        this.queue=run.catch(()=>null)
        return run
    }
    async agentLoop(question,system,propose){
        const loop=[]   // the working set of tool turns, resent at every step
        const maxTurns=MAX_AGENT_TURNS
        for(let turn=0;turn<maxTurns;turn++){
            if(this.destroyed) return {answer:null,sources:null}
            const messages=await compactContext([
                {role:"system",content:system},
                ...this.history.slice(-MAX_HISTORY_MESSAGES),
                {role:"user",content:question},
                ...loop.slice(-MAX_AGENT_LOOP_MESSAGES)
            ])
            const raw=await this.callGenerate(messages)
            if(!raw){
                return {answer:"Le modèle a renvoyé une réponse vide. Réessayez, ou vérifiez le modèle et l'endpoint choisis (le provider peut être en surcharge).",sources:null}
            }
            const obj=extractJson(raw)
            if(!obj){
                if(turn===maxTurns-1) break
                loop.push({role:"user",content:"Réponds UNIQUEMENT en JSON ({\"action\":...} ou {\"answer\":...})."})
                continue
            }
            if(typeof obj.answer==="string"&&obj.answer.trim()){
                const answer=obj.answer.trim()
                this.history.push({role:"user",content:question})
                this.history.push({role:"assistant",content:answer})
                return {answer,sources:null}
            }
            if(typeof obj.action==="string"&&obj.action.trim()){
                const action=obj.action.trim()
                const {ok,error,args}=validateAction(action,obj.args)
                if(!ok){
                    loop.push({role:"user",content:`Action « ${action} » refusée par la validation: ${error}. Propose autre chose ou réponds.`})
                    continue
                }
                const summary=summarizeAction(action,args)
                let verdict
                try{
                    verdict=(typeof propose==="function")
                        ?await propose(action,args,summary)
                        :{approved:true,result:null}
                }catch(err){
                    verdict={approved:false,result:null,reason:String(err?.message??err)}
                }
                if(verdict?.approved){
                    const result=verdict.result
                    const resultJson=(typeof result==="object")
                        ?JSON.stringify(result)
                        :String(result??"{}")
                    /* An action that FAILED must put the model on the repair
                       path — the old « exécutée. Résultat: {"ok":false...} »
                       wording let a small local model believe the step had
                       worked. A `connect` that names a missing node gets an
                       explicit next-step instruction. */
                    let feedback
                    if(result&&typeof result==="object"&&result.ok===false&&typeof result.error==="string"){
                        const error=result.error
                        const missing=error.match(/Aucun nœud nommé « ([^»]+) »/)
                        if(missing){
                            const name=missing[1]
                            feedback=`L'action « ${summary} » a ÉCHOUÉ: ${error}. `+
                                `Lis d'abord l'état avec getState (titres EXACTS et ports libres). `+
                                `Si aucun nœud « ${name} » n'existe, propose createNode avec ce titre et le bon type de nœud pour ce que tu voulais câbler, puis propose à nouveau la connexion qui vient d'échouer.`
                        }else if(/existe déjà/.test(error)){
                            feedback=`L'action « ${summary} » a ÉCHOUÉ: ${error}. `+
                                `Ne recrée PAS ce nœud: propose connect avec le titre existant, ou choisis un titre différent si tu veux vraiment un second exemplaire.`
                        }else if(/n'a pas de sortie|n'a pas d'entrée|boucle|déjà en aval/.test(error)){
                            feedback=`L'action « ${summary} » a ÉCHOUÉ: ${error}. `+
                                `Relis l'état avec getState pour les ports disponibles (entrées/sorties libres), propose une connexion valide dans le sens du pipeline, ou réponds si le pipeline demandé est déjà complet.`
                        }else{
                            feedback=`L'action « ${summary} » a ÉCHOUÉ: ${error}. `+
                                `Propose une action correctrice, ou réponds si le pipeline demandé est déjà complet.`
                        }
                    }else{
                        feedback=`Action « ${summary} » exécutée avec succès. Résultat: ${resultJson}`
                    }
                    loop.push({role:"user",content:feedback})
                }else{
                    loop.push({role:"user",content:`Action « ${summary} » REFUSÉE par l'utilisateur. Propose une autre action ou conclus par une réponse.`})
                }
                continue
            }
            if(turn===maxTurns-1) break
            loop.push({role:"user",content:"Objet JSON invalide: il faut une clé \"answer\" (texte) ou \"action\" (nom d'outil). Réponds-en un valide."})
        }
        return {answer:"Je n'ai pas pu mener le pipeline à terme dans le nombre d'étapes permis.",sources:null}
    }
    /* Put something in the bot's mouth without asking the model for it. The
       greeting is ours, but the conversation that follows must still know it
       happened, or the first user message answers a bot that has not said
       hello yet. */
    seed(text){
        if(this.destroyed||!text){
            return
        }
        this.history.push({role:"assistant",content:text})
    }
    /* Free the conversation. The model itself stays warm in Ollama's cache —
       unloading it would make the next private room pay the load again. */
    destroy(){
        this.destroyed=true
        this.history=[]
        this.queue=Promise.resolve()
    }
}

module.exports={AiBot,BOT_NAME,DEFAULT_SYSTEM_PROMPT,DOC_SYSTEM_PROMPT,RELAXED_DOC_SYSTEM_PROMPT,OLLAMA_URL,DEFAULT_BASE_URL,AI_API_KEY,DEFAULT_MODEL}
