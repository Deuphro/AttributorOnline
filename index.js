// Importation des modules nécessaires
const http = require('http');
const https = require('https')
const { exec , spawn } = require('child_process');
const path=require('path')
const fs=require("fs")

// Chat WebSocket server (optional - enabled via ENABLE_CHAT=true)
let attachChatServer = null;
if (process.env.ENABLE_CHAT === 'true') {
  try {
    attachChatServer = require('./chat/server.js').attachChatServer;
    console.log('[Chat] WebSocket chat server enabled');
  } catch (e) {
    console.warn('[Chat] Failed to load chat server:', e.message);
  }
}

// Configuration du serveur HTTP.
// Le shell desktop (Electron) lance ce fichier avec des ports libres pilotés
// par l'environnement: HOST/PORT/TOOLS_PORT/ENABLE_TOOLS/UPLOADS_DIR.
const hostname = process.env.HOST || '0.0.0.0';
const port = Number(process.env.PORT) || 8080;
const toolsPort = Number(process.env.TOOLS_PORT) || 3001;
// Racine des uploads MsConvert: déplaçable (la desktop l'installe dans
// userData, là où le dossier de l'application n'est pas toujours en écriture).
const UPLOADS_DIR = process.env.UPLOADS_DIR || path.join(__dirname, 'uploads');
/*
const SSLoptions={
    key:fs.readFileSync('/etc/letsencrypt/live/attributor.fr/privkey.pem'),
    cert:fs.readFileSync('/etc/letsencrypt/live/attributor.fr/fullchain.pem')
}
*/
function splitBuffer(buffer, boundary) {
    const parts = [];
    let start = buffer.indexOf(boundary) + boundary.length + 2; // Skip the initial CRLF
    let end = buffer.indexOf(boundary, start);
    while (end !== -1) {
        parts.push(buffer.slice(start, end));
        start = end + boundary.length + 2; // Skip the boundary and CRLF
        end = buffer.indexOf(boundary, start);
    }
    return parts;
}

function getMimeType(filePath) {
    const ext = path.extname(filePath).toLowerCase();
    const mimeTypes = {
        '.html': 'text/html',
        '.css': 'text/css',
        '.js': 'application/javascript',
        '.mjs': 'application/javascript',
        '.json': 'application/json',
        '.png': 'image/png',
        '.jpg': 'image/jpeg',
        '.jpeg': 'image/jpeg',
        '.gif': 'image/gif',
        '.svg': 'image/svg+xml',
        '.ico': 'image/x-icon',
        '.wav': 'audio/wav',
        '.mp3': 'audio/mpeg',
        '.mp4': 'video/mp4',
        '.woff': 'font/woff',
        '.woff2': 'font/woff2',
        '.ttf': 'font/ttf',
        '.eot': 'application/vnd.ms-fontobject',
        '.otf': 'font/otf',
        '.wasm': 'application/wasm'
    };
    return mimeTypes[ext] || 'application/octet-stream';
}

function serveStaticFileLimited(req, res) {
    //Strip query string and decode: an import like /scripts/app/index.js?v=2
    //must map to the file, not miss the allowlist and hang.
    let urlPath = req.url.split('?')[0];
    try {
        urlPath = decodeURIComponent(urlPath);
    } catch {
        //keep raw on bad encoding, the read below will 404
    }
    if (urlPath === '/') {
        urlPath = '/index.html';
    }
    //Generic roots instead of a per-file map: every refactor that adds a
    //module (scripts/app/, scripts/core/, scripts/flow/, ...) was a 404 or
    //a hang waiting to happen. Only these public roots are servable — no
    //.git, no node_modules, no uploads (served by serveUploadsFile), no src/.
    const publicRoots = ['/scripts/', '/styles/', '/resources/', '/data/', '/XOP/rust-extension/pkg/', '/FRONTPAGE/'];
    const exactFiles = new Set(['/index.html', '/TOOLS/index.html']);
    const allowed = exactFiles.has(urlPath) || publicRoots.some(root => urlPath.startsWith(root));
    console.log("This file is served by serveStaticFileLimited: ", req.url)
    if (!allowed) {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('File not found');
        return;
    }
    const relativePath = urlPath.replace(/^\/+/, '');
    const filePath = path.normalize(path.join(__dirname, relativePath));
    if (!filePath.startsWith(__dirname)) {
        res.writeHead(403, { 'Content-Type': 'text/plain' });
        res.end('Forbidden');
        return;
    }
    fs.readFile(filePath, (err, data) => {
        if (err) {
            res.writeHead(404, { 'Content-Type': 'text/plain' });
            res.end('File not found');
        } else {
            const mimeType = getMimeType(filePath);
            res.writeHead(200, { 'Content-Type': mimeType });
            res.end(data);
        }
    });
}

function serveUploadsFile(req, res) {
    const urlPath = req.url.replace(/^\/uploads\/outputs\//, '')
    const safePath = path.basename(urlPath)
    const filePath = path.join(UPLOADS_DIR, 'outputs', safePath)
    const uploadsDir = path.join(UPLOADS_DIR, 'outputs')
    if (!filePath.startsWith(uploadsDir)) {
        res.writeHead(403, { 'Content-Type': 'text/plain' })
        res.end('Forbidden')
        return
    }
    console.log("This file is served by serveUploadsFile: ", req.url)
    fs.readFile(filePath, (err, data) => {
        if (err) {
            res.writeHead(404, { 'Content-Type': 'text/plain' });
            res.end('File not found');
        } else {
            const mimeType = getMimeType(filePath);
            res.writeHead(200, { 'Content-Type': mimeType });
            res.end(data);
        }
    });
}

// Création du serveur HTTP principal
const server = http.createServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*'); // Permettre les requêtes de n'importe quelle origine
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    if (req.method === 'OPTIONS') {
        res.writeHead(204);
        res.end();
        return;
    }
    if (req.method === 'GET') {
        console.log(req.url)
        if(req.url.match("/uploads/outputs")){
            serveUploadsFile(req,res)
        }else{
            serveStaticFileLimited(req, res)
        }
    }else if(req.method === 'POST'){
        console.log(req.url)
        if(req.url.split('?')[0] === '/api/knowledge/search'){
            require('./chat/knowledge.js').handleSearch(req,res)
            return
        }
        if(req.url.startsWith('/api/llm/relay')){
            /* Relais LLM : chaque utilisateur amène url+clé+modèle, notre
               serveur relaie vers l'endpoint. Évite le CORS navigateur, la clé
               n'est jamais stockée ni journalisée (voir chat/relay.js). */
            require('./chat/relay.js').handleRelay(req,res)
            return
        }
        if(req.url.match("/uploads/outputs")){
            console.log("on est bien dans le Post avec l'url pour DL")
            serveUploadsFile(req,res)
        }else if(req.headers['content-type']?.includes('multipart/form-data')){
            let boundary=Buffer.from('--'+req.headers['content-type'].split('boundary=')[1])
            let chunks=[]
            req.on('data',chunk=>{chunks.push(chunk)})
            req.on('end',()=>{
                let body=Buffer.concat(chunks)
                let parts = splitBuffer(body,boundary)
                parts.forEach(part=>{
                    const headerEnd=part.indexOf('\r\n\r\n')
                    if(headerEnd !== -1){
                        const header = part.slice(0,headerEnd).toString()
                        const content=part.slice(headerEnd+4,part.length-2)
                        if(header.includes('Content-Disposition')){
                            const nameMatch=header.match(/name="([^"]+)"/)
                            const filenameMatch=header.match(/filename="([^"]+)"/)
                            const contentTypeMatch=header.match(/Content-Type: (.+)/)
                            if(filenameMatch && contentTypeMatch){
                                const safeName=path.basename(filenameMatch[1])
                                if(!safeName.toLowerCase().endsWith('.raw')){
                                    res.writeHead(400, { 'Content-Type': "text/html" })
                                    res.end('Only .raw files are accepted')
                                    return
                                }
                                const filePath=path.join(UPLOADS_DIR,safeName)
                                const uploadsDir=path.join(UPLOADS_DIR)
                                if(!filePath.startsWith(uploadsDir)){
                                    res.writeHead(403, { 'Content-Type': "text/html" })
                                    res.end('Forbidden')
                                    return
                                }
                                fs.writeFileSync(filePath,content)//,{encoding:'binary'})
                                res.writeHead(201, { 'Content-Type': "text/html" })
                                res.write(`${safeName} is on the server waiting for msConvert.\r\n`)
                                const msconvertPath = path.join(__dirname, 'msConverter', 'msconvert.exe');
                                const inputFilePath = path.join(UPLOADS_DIR, safeName);
                                const outputDirPath = path.join(UPLOADS_DIR, 'outputs');
                                // Sur Windows (notamment la desktop), msconvert.exe tourne en
                                // natif ; sur le serveur Linux de production, il passe par wine.
                                let child;
                                if (process.platform === 'win32') {
                                    child = spawn(msconvertPath, [inputFilePath, '-o', outputDirPath, '--text']);
                                } else {
                                    const winePath = '/usr/bin/wine';
                                    child = spawn(winePath, [msconvertPath, inputFilePath, '-o', outputDirPath, '--text']);
                                }
                                child.stdout.on('data', (data) => {
                                    console.log(`stdout: ${data}`);
                                });
                                child.stderr.on('data', (data) => {
                                    console.error(`stderr: ${data}`);
                                });
                                child.on('close', (code) => {
                                    console.log(`Child process exited with code ${code}`);
                                    if(code===0){
                                        const textFileName=safeName.replace(".raw",".txt")
                                        res.write(`${safeName} has been correctly converted and is ready for download.`)
                                        res.end(textFileName)
                                    }else{
                                        res.write(`${safeName} has NOT been correctly converted.`)
                                        res.end()
                                    }
                                })
                            }
                        }
                    }
                    
                })
            })
        }else{
            res.statusCode = 200;
            res.setHeader('Content-Type', 'text/plain');
            res.end(`Oui c'est une requete POST !!!`);
        }
    } else {
        res.statusCode = 405;
        res.setHeader('Content-Type', 'text/plain');
        res.end('Unauthorize command.\n');
    }
});

// Configuration du serveur pour tools.attributor.fr
// TOOLS est la racine web (ne PAS l’exposer dans l’URL)

const toolsRoot = path.join(__dirname, 'TOOLS');

function getClientIp(req) {
    const forwarded = req.headers['x-forwarded-for'];
    return forwarded ? forwarded.split(',')[0].trim() : req.socket.remoteAddress;
}

const toolsServer = http.createServer((req, res) => {
    if (req.method !== 'GET') {
        res.writeHead(405);
        return res.end();
    }

    let urlPath = req.url === '/' ? '/index.html' : req.url;
    const safePath = path.normalize(urlPath).replace(/^(\.\.[\/\\])+/, '');
    const filePath = path.join(toolsRoot, safePath);

    if (!filePath.startsWith(toolsRoot)) {
        res.writeHead(403);
        return res.end();
    }

    fs.readFile(filePath, (err, data) => {
        const clientIp = getClientIp(req);

        if (err) {
            console.log(`[TOOLS] 404 ${urlPath} ← ${clientIp}`);
            res.writeHead(404);
            return res.end('Not found');
        }

        console.log(`[TOOLS] 200 ${urlPath} ← ${clientIp}`);

        res.writeHead(200, {
            'Content-Type': getMimeType(filePath)
        });
        res.end(data);
    });
});

// Démarre le serveur pour tools.attributor.fr
toolsServer.listen(toolsPort, hostname, () => {
    console.log(`Tools server started at http://${hostname}:${toolsPort}/`);
});

// Attach chat WebSocket server if enabled
if (attachChatServer) {
    attachChatServer(server);
    console.log('[Chat] WebSocket server attached to main HTTP server');
}

// Démarre le serveur
server.listen(port, hostname, () => {
    console.log(`Server started at http://${hostname}:${port}/`);
});

/*
//http redirection by creating another server
const httpServer=http.createServer((req,res)=>{
    res.writeHead(301,{"Location":`https://${req.headers.host}${req.url}`})
    res.end()
})

httpServer.listen(80,hostname,()=>{
    console.log('HTTP Server is running on port 80 and redirecting to HTTPS')
})
*/