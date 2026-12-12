// Serveur sans dépendance externe : Node.js >= 22.13 (module intégré node:sqlite).
const http=require('http'),fs=require('fs'),path=require('path'),crypto=require('crypto');
const {DatabaseSync}=require('node:sqlite');
const PORT=process.env.PORT||3000,DIR=process.env.DATA_DIR||path.join(__dirname,'data'),PUB=path.join(__dirname,'public');
fs.mkdirSync(DIR,{recursive:true});
const db=new DatabaseSync(path.join(DIR,'ecole.db'));
db.exec(`PRAGMA journal_mode=WAL;PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY,username TEXT UNIQUE NOT NULL,name TEXT NOT NULL,role TEXT NOT NULL CHECK(role IN('admin','enseignant')),hash TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY,userId TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS settings(k TEXT PRIMARY KEY,v TEXT);
CREATE TABLE IF NOT EXISTS years(id TEXT PRIMARY KEY,name TEXT UNIQUE NOT NULL,status TEXT NOT NULL DEFAULT 'archived' CHECK(status IN('active','archived')));
CREATE UNIQUE INDEX IF NOT EXISTS one_active ON years(status) WHERE status='active';
CREATE TABLE IF NOT EXISTS classes(id TEXT PRIMARY KEY,yearId TEXT NOT NULL REFERENCES years(id),name TEXT NOT NULL,"order" INTEGER NOT NULL,terminal INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS subjects(id TEXT PRIMARY KEY,classId TEXT NOT NULL REFERENCES classes(id) ON DELETE CASCADE,name TEXT NOT NULL,coef REAL NOT NULL CHECK(coef>=0),"max" REAL NOT NULL CHECK("max">0));
CREATE TABLE IF NOT EXISTS students(id TEXT PRIMARY KEY,matricule TEXT,nom TEXT NOT NULL,prenom TEXT,sexe TEXT,naissance TEXT,parent TEXT,contact TEXT);
CREATE TABLE IF NOT EXISTS enr(id TEXT PRIMARY KEY,studentId TEXT NOT NULL REFERENCES students(id),classId TEXT NOT NULL REFERENCES classes(id),yearId TEXT NOT NULL REFERENCES years(id),decision TEXT DEFAULT '',moy REAL,UNIQUE(studentId,yearId));
CREATE TABLE IF NOT EXISTS notes(enrId TEXT NOT NULL REFERENCES enr(id) ON DELETE CASCADE,subjectId TEXT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,term INTEGER NOT NULL CHECK(term BETWEEN 1 AND 4),value REAL NOT NULL CHECK(value>=0),PRIMARY KEY(enrId,subjectId,term));`);
const q=(s,...a)=>db.prepare(s).all(...a),one=(s,...a)=>db.prepare(s).get(...a),run=(s,...a)=>db.prepare(s).run(...a);
const uid=()=>crypto.randomUUID(),E=(s,m)=>({s,m}),norm=v=>typeof v==='boolean'?+v:v;
const tx=f=>{db.exec('BEGIN');try{const r=f();db.exec('COMMIT');return r}catch(e){db.exec('ROLLBACK');throw e}};
// ---- mots de passe et sessions
const hashPw=p=>{const s=crypto.randomBytes(16).toString('hex');return s+':'+crypto.scryptSync(p,s,64).toString('hex')};
const checkPw=(p,h)=>{const[s,k]=h.split(':');return crypto.timingSafeEqual(crypto.scryptSync(p,s,64),Buffer.from(k,'hex'))};
const session=req=>{const m=/(?:^|; )sid=([a-f0-9]+)/.exec(req.headers.cookie||'');return m?one('SELECT u.id,u.username,u.name,u.role FROM sessions s JOIN users u ON u.id=s.userId WHERE s.id=? AND s.expires>?',m[1],Date.now()):null};
const fails=new Map();
if(!one('SELECT 1 x FROM users')){const pw=process.env.ADMIN_PASSWORD||crypto.randomBytes(6).toString('hex'),un=process.env.ADMIN_USER||'admin';
  run('INSERT INTO users VALUES(?,?,?,?,?)',uid(),un,'Administrateur','admin',hashPw(pw));
  console.log(`Compte administrateur créé : ${un} / ${pw}${process.env.ADMIN_PASSWORD?'':'  (notez ce mot de passe, il ne sera plus affiché)'}`)}
// ---- règles métier
const active=yid=>{const y=one('SELECT status FROM years WHERE id=?',yid);if(!y)throw E(404,'Année introuvable');if(y.status!=='active')throw E(409,'Année archivée : modification impossible')};
const clsYear=id=>{const c=one('SELECT yearId FROM classes WHERE id=?',id);if(!c)throw E(404,'Classe introuvable');return c.yearId};
const patch=(t,id,b,cols)=>{const ks=cols.filter(c=>c in b);if(!ks.length)throw E(400,'Aucune modification');
  if(!run(`UPDATE ${t} SET ${ks.map(k=>`"${k}"=?`).join(',')} WHERE id=?`,...ks.map(k=>norm(b[k])),id).changes)throw E(404,'Introuvable')};
const need=(v,m)=>{if(v===undefined||v===null||String(v).trim()==='')throw E(400,m)};
const moyOf=e=>{let w=0,c=0;q('SELECT s.coef,s."max" mx,(SELECT COALESCE(SUM(value),0)/4.0 FROM notes n WHERE n.enrId=? AND n.subjectId=s.id) a FROM subjects s WHERE s.classId=?',e.id,e.classId).forEach(s=>{w+=s.a/s.mx*10*s.coef;c+=s.coef});return c?w/c:0};
function closeYear(id,name){need(name,"Nom de l'année suivante requis");return tx(()=>{
  const y=one('SELECT * FROM years WHERE id=?',id);if(!y||y.status!=='active')throw E(409,"Seule l'année active peut être clôturée");
  if(one('SELECT 1 x FROM years WHERE name=?',name))throw E(409,'Cette année existe déjà');
  const nid=uid(),map={};run("INSERT INTO years VALUES(?,?,'archived')",nid,name);
  q('SELECT * FROM classes WHERE yearId=?',id).forEach(c=>{const n=uid();map[c.id]=n;run('INSERT INTO classes VALUES(?,?,?,?,?)',n,nid,c.name,c.order,c.terminal);
    q('SELECT * FROM subjects WHERE classId=?',c.id).forEach(s=>run('INSERT INTO subjects VALUES(?,?,?,?,?)',uid(),n,s.name,s.coef,s.max))});
  const nc=q('SELECT * FROM classes WHERE yearId=?',nid),r={newYearId:nid,admis:0,maintenus:0,sortants:0};
  q('SELECT * FROM enr WHERE yearId=?',id).forEach(e=>{const c=one('SELECT * FROM classes WHERE id=?',e.classId),m=moyOf(e),adm=m>=5;let dest=null,dec;
    if(!adm){dec='Maintenu';dest=map[c.id];r.maintenus++}else if(c.terminal){dec='Sortant';r.sortants++}else{dec='Admis';r.admis++;const n=nc.find(x=>x.order===c.order+1);dest=n&&n.id}
    run('UPDATE enr SET decision=?,moy=? WHERE id=?',dec,m,e.id);if(dest)run("INSERT INTO enr VALUES(?,?,?,?,'',NULL)",uid(),e.studentId,dest,nid)});
  run("UPDATE years SET status='archived' WHERE id=?",id);run("UPDATE years SET status='active' WHERE id=?",nid);return r})}
// ---- routes (rôles : null = public, 'any' = connecté, tableau = rôles autorisés)
const routes=[],on=(m,p,roles,fn)=>routes.push([m,new RegExp('^'+p.replace(/:(\w+)/g,'(?<$1>[^/]+)')+'$'),roles,fn]);
const ADM=['admin'],ANY='any';
on('POST','/api/login',null,({b,req,res})=>{const ip=req.socket.remoteAddress,f=fails.get(ip)||{n:0,t:Date.now()};if(Date.now()-f.t>9e5){f.n=0;f.t=Date.now()}
  if(f.n>=10)throw E(429,'Trop de tentatives, réessayez dans 15 minutes');
  const u=one('SELECT * FROM users WHERE username=?',String(b.username||'').trim());
  if(!u||!checkPw(String(b.password||''),u.hash)){f.n++;fails.set(ip,f);throw E(401,'Identifiant ou mot de passe incorrect')}
  fails.delete(ip);const sid=crypto.randomBytes(32).toString('hex');run('DELETE FROM sessions WHERE expires<?',Date.now());run('INSERT INTO sessions VALUES(?,?,?)',sid,u.id,Date.now()+432e5);
  res.setHeader('Set-Cookie',`sid=${sid}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200`);return{ok:true}});
on('POST','/api/logout',ANY,({req,res})=>{const m=/sid=([a-f0-9]+)/.exec(req.headers.cookie||'');if(m)run('DELETE FROM sessions WHERE id=?',m[1]);res.setHeader('Set-Cookie','sid=; Max-Age=0; Path=/')});
on('GET','/api/bootstrap',ANY,({u})=>{const notes={};q('SELECT * FROM notes').forEach(n=>notes[`${n.enrId}|${n.subjectId}|${n.term}`]=n.value);
  return{me:u,school:(one("SELECT v FROM settings WHERE k='school'")||{v:'Établissement scolaire'}).v,cfg:Object.fromEntries(q('SELECT k,v FROM settings').map(r=>[r.k,r.v])),years:q('SELECT * FROM years ORDER BY name'),classes:q('SELECT * FROM classes'),subjects:q('SELECT * FROM subjects'),
    students:q('SELECT * FROM students'),enr:q('SELECT * FROM enr'),notes,users:u.role==='admin'?q('SELECT id,username,name,role FROM users ORDER BY username'):undefined}});
const CFG=['school','header','address','phone','email','director','logo'];
on('PUT','/api/settings',ADM,({b})=>{const ks=CFG.filter(k=>k in b);if(!ks.length)throw E(400,'Aucune modification');
  for(const k of ks){const v=String(b[k]??'');if(k==='school'&&!v.trim())throw E(400,"Nom de l'école requis");
    if(k==='logo'){if(v&&(v.length>7e5||!/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+\/=]+$/.test(v)))throw E(400,'Logo invalide (PNG, JPEG ou WebP, 500 Ko maximum)')}else if(v.length>300)throw E(400,'Texte trop long (300 caractères maximum)');
    run("INSERT INTO settings VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v",k,v)}});
on('POST','/api/years',ADM,({b})=>{need(b.name,"Nom de l'année requis");if(one('SELECT 1 x FROM years WHERE name=?',b.name))throw E(409,'Cette année existe déjà');
  const a=one("SELECT 1 x FROM years WHERE status='active'");const id=uid();run('INSERT INTO years VALUES(?,?,?)',id,b.name,a?'archived':'active');return{id}});
on('POST','/api/years/:id/close',ADM,({p,b})=>closeYear(p.id,b.name));
on('POST','/api/classes',ADM,({b})=>{need(b.name,'Nom de classe requis');active(b.yearId);const id=uid();run('INSERT INTO classes VALUES(?,?,?,?,?)',id,b.yearId,b.name,Number(b.order)||1,+!!b.terminal);return{id}});
on('PATCH','/api/classes/:id',ADM,({p,b})=>{active(clsYear(p.id));patch('classes',p.id,b,['name','order','terminal'])});
on('DELETE','/api/classes/:id',ADM,({p})=>{active(clsYear(p.id));if(one('SELECT 1 x FROM enr WHERE classId=?',p.id))throw E(409,'Cette classe contient des élèves');run('DELETE FROM classes WHERE id=?',p.id)});
on('POST','/api/subjects',ADM,({b})=>{active(clsYear(b.classId));need(b.name,'Nom de matière requis');const id=uid();run('INSERT INTO subjects VALUES(?,?,?,?,?)',id,b.classId,b.name,Number(b.coef),Number(b.max));return{id}});
on('PATCH','/api/subjects/:id',ADM,({p,b})=>{const s=one('SELECT classId FROM subjects WHERE id=?',p.id);if(!s)throw E(404,'Matière introuvable');active(clsYear(s.classId));
  if('max' in b&&!(Number(b.max)>0))throw E(400,'Le barème doit être supérieur à 0');if('coef' in b&&Number(b.coef)<0)throw E(400,'Coefficient invalide');patch('subjects',p.id,b,['name','coef','max'])});
on('DELETE','/api/subjects/:id',ADM,({p})=>{const s=one('SELECT classId FROM subjects WHERE id=?',p.id);if(!s)throw E(404,'Matière introuvable');active(clsYear(s.classId));run('DELETE FROM subjects WHERE id=?',p.id)});
on('POST','/api/classes/:id/copy-subjects',ADM,({p,b})=>{active(clsYear(p.id));tx(()=>q('SELECT * FROM subjects WHERE classId=?',b.from).forEach(s=>run('INSERT INTO subjects VALUES(?,?,?,?,?)',uid(),p.id,s.name,s.coef,s.max)))});
on('POST','/api/enrollments',ADM,({b})=>{need(b.nom,'Nom requis');const yid=clsYear(b.classId);active(yid);const s=uid(),e=uid();
  tx(()=>{run('INSERT INTO students VALUES(?,?,?,?,?,?,?,?)',s,b.matricule||'',b.nom,b.prenom||'',b.sexe||'',b.naissance||'',b.parent||'',b.contact||'');run("INSERT INTO enr VALUES(?,?,?,?,'',NULL)",e,s,b.classId,yid)});return{id:e}});
on('PATCH','/api/enrollments/:id',ADM,({p,b})=>{const e=one('SELECT yearId FROM enr WHERE id=?',p.id);if(!e)throw E(404,'Inscription introuvable');active(e.yearId);
  if(clsYear(b.classId)!==e.yearId)throw E(400,"La classe doit appartenir à la même année");patch('enr',p.id,b,['classId'])});
on('PATCH','/api/students/:id',ADM,({p,b})=>patch('students',p.id,b,['matricule','nom','prenom','sexe','naissance','parent','contact']));
on('PUT','/api/notes',['admin','enseignant'],({b})=>{const e=one('SELECT yearId,classId FROM enr WHERE id=?',b.enrollmentId),s=one('SELECT classId,"max" mx FROM subjects WHERE id=?',b.subjectId);
  if(!e||!s||s.classId!==e.classId)throw E(400,"Matière incompatible avec la classe de l'élève");active(e.yearId);const t=Number(b.term);if(![1,2,3,4].includes(t))throw E(400,'Trimestre invalide');
  if(b.value===null)return void run('DELETE FROM notes WHERE enrId=? AND subjectId=? AND term=?',b.enrollmentId,b.subjectId,t);
  const v=Number(b.value);if(!(v>=0&&v<=s.mx))throw E(400,`La note doit être comprise entre 0 et ${s.mx}`);
  run('INSERT INTO notes VALUES(?,?,?,?) ON CONFLICT(enrId,subjectId,term) DO UPDATE SET value=excluded.value',b.enrollmentId,b.subjectId,t,v)});
const admins=()=>one("SELECT COUNT(*) n FROM users WHERE role='admin'").n;
on('GET','/api/users',ADM,()=>q('SELECT id,username,name,role FROM users ORDER BY username'));
on('POST','/api/users',ADM,({b})=>{if(!/^[a-z0-9._-]{3,30}$/i.test(b.username||''))throw E(400,'Identifiant : 3 à 30 caractères (lettres, chiffres, . _ -)');if(String(b.password||'').length<8)throw E(400,'Mot de passe : 8 caractères minimum');
  if(!['admin','enseignant'].includes(b.role))throw E(400,'Rôle invalide');if(one('SELECT 1 x FROM users WHERE username=?',b.username))throw E(409,'Identifiant déjà utilisé');run('INSERT INTO users VALUES(?,?,?,?,?)',uid(),b.username,b.name||b.username,b.role,hashPw(b.password))});
on('PATCH','/api/users/:id',ADM,({p,b})=>{const t=one('SELECT * FROM users WHERE id=?',p.id);if(!t)throw E(404,'Utilisateur introuvable');
  if('role' in b){if(!['admin','enseignant'].includes(b.role))throw E(400,'Rôle invalide');if(t.role==='admin'&&b.role!=='admin'&&admins()<=1)throw E(409,'Il faut au moins un administrateur')}
  if('password' in b){if(String(b.password).length<8)throw E(400,'Mot de passe : 8 caractères minimum');run('UPDATE users SET hash=? WHERE id=?',hashPw(b.password),p.id);run('DELETE FROM sessions WHERE userId=?',p.id)}
  if('role' in b||'name' in b)patch('users',p.id,b,['role','name'])});
on('DELETE','/api/users/:id',ADM,({p,u})=>{const t=one('SELECT * FROM users WHERE id=?',p.id);if(!t)throw E(404,'Utilisateur introuvable');if(t.id===u.id)throw E(409,'Vous ne pouvez pas supprimer votre propre compte');
  if(t.role==='admin'&&admins()<=1)throw E(409,'Il faut au moins un administrateur');run('DELETE FROM users WHERE id=?',p.id)});
// ---- jeu de démonstration (DEMO=1, base vide)
if(process.env.DEMO&&!one('SELECT 1 x FROM years'))tx(()=>{const y=uid();run("INSERT INTO years VALUES(?,'2025-2026','active')",y);let k=0;
  [['6e',1,0,[['Maths',4,20],['Français',4,20],['Histoire',2,10],['Dessin',1,5]]],['5e',2,0,[['Maths',3,10],['Français',3,20],['Sciences',2,10],['Anglais',2,10]]],['4e',3,1,[['Maths',4,20],['Français',3,20],['Physique',2,10],['Anglais',2,10]]]].forEach(([n,o,t,ms])=>{
    const c=uid();run('INSERT INTO classes VALUES(?,?,?,?,?)',c,y,n,o,t);const ss=ms.map(m=>{const s=uid();run('INSERT INTO subjects VALUES(?,?,?,?,?)',s,c,m[0],m[1],m[2]);return[s,m[2]]});
    for(let i=0;i<3;i++,k++){const s=uid(),e=uid();run('INSERT INTO students VALUES(?,?,?,?,?,?,?,?)',s,'M'+(100+k),'ELEVE'+k,'Prénom'+k,k%2?'F':'M','','','');run("INSERT INTO enr VALUES(?,?,?,?,'',NULL)",e,s,c,y);
      ss.forEach(([sid,mx])=>[1,2,3,4].forEach(t=>run('INSERT INTO notes VALUES(?,?,?,?)',e,sid,t,Math.round(Math.min(1,Math.max(0,[.8,.55,.3][i]+((t*7+k*3)%5-2)*.04))*mx*2)/2)))}})});
// ---- serveur HTTP
const json=(res,c,o)=>{res.writeHead(c,{'Content-Type':'application/json; charset=utf-8','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(o))};
const body=req=>new Promise((ok,ko)=>{let b='';req.on('data',c=>{b+=c;if(b.length>1e6){req.destroy();ko(E(413,'Requête trop volumineuse'))}});req.on('end',()=>{try{ok(b?JSON.parse(b):{})}catch{ko(E(400,'JSON invalide'))}})});
const MIME={'.html':'text/html; charset=utf-8','.js':'text/javascript','.css':'text/css'};
http.createServer(async(req,res)=>{try{const url=new URL(req.url,'http://x');
  if(url.pathname.startsWith('/api/')){const rt=routes.find(([m,re])=>m===req.method&&re.test(url.pathname));if(!rt)throw E(404,'Route inconnue');
    const u=session(req);if(rt[2]){if(!u)throw E(401,'Session expirée : reconnectez-vous');if(rt[2]!==ANY&&!rt[2].includes(u.role))throw E(403,"Accès refusé pour votre rôle")}
    if(req.method!=='GET'&&!/json/.test(req.headers['content-type']||''))throw E(415,'Content-Type JSON requis');
    const b=req.method==='GET'?{}:await body(req);return json(res,200,rt[3]({u,p:url.pathname.match(rt[1]).groups||{},qs:url.searchParams,b,req,res})||{ok:true})}
  const f=path.join(PUB,url.pathname==='/'?'index.html':decodeURIComponent(url.pathname));
  if(!f.startsWith(PUB+path.sep)||!fs.existsSync(f)||fs.statSync(f).isDirectory()){res.writeHead(404,{'Content-Type':'text/plain'});return res.end('Introuvable')}
  res.writeHead(200,{'Content-Type':MIME[path.extname(f)]||'application/octet-stream','X-Content-Type-Options':'nosniff'});res.end(fs.readFileSync(f))
}catch(e){if(!e.s)console.error(e);json(res,e.s||500,{error:e.m||(String(e.message||'').includes('UNIQUE')?'Valeur déjà existante':'Erreur serveur')})}
}).listen(PORT,()=>console.log(`Application sur http://localhost:${PORT}`));
