const fs=require('node:fs'),path=require('node:path'),exec=require('node:child_process').execFileSync;
const go=(...args)=>exec('go',args,{encoding:'utf8',env:{...process.env,GOOS:'windows',GOARCH:'amd64',CGO_ENABLED:'0'}}).trim();
const lines=go('list','-tags','desktop,production','-deps','-f','{{with .Module}}{{.Path}}|{{.Dir}}{{end}}','.').split('\n');
let txt='toshell · 第三方组件许可\n';
function append(name,file){txt+='\n\n========== '+name+' ==========\n'+fs.readFileSync(file,'utf8')}
const root=go('env','GOROOT');
append('Go',fs.existsSync(path.join(root,'LICENSE'))?path.join(root,'LICENSE'):path.join(root,'..','LICENSE'));
for(const line of [...new Set(lines)].sort()){
 const [name,dir]=line.split('|');if(!dir||name==='toshell/windows')continue;
 const files=fs.readdirSync(dir).filter(s=>/^(license|copying|notice)(?:\.md|\.txt)?$/i.test(s));
 if(!files.length)throw Error('组件缺少许可：'+name);for(const file of files)append(name,path.join(dir,file))
}
for(const file of fs.readdirSync('ui/vendor').filter(s=>s.endsWith('LICENSE.txt')))append(file,path.join('ui/vendor',file));
fs.writeFileSync('build/package/NOTICES.txt','\ufeff'+txt);
fs.writeFileSync('build/package/README.txt','\ufeff'+fs.readFileSync('README.txt','utf8').replace(/\r?\n/g,'\r\n'));
