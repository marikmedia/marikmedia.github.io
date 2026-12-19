# audio mix + word timings + timeline for recorder. A=/home/user/fv/a (vo/, music.mp3)
import json, re, subprocess, difflib, numpy as np
import os
A=os.path.dirname(os.path.abspath(__file__)); OUT=A; SR=44100
ORDER=['s1','s2','s3','s4','s5','s6','s7','s8']
# subtitle (display) text per line — what viewer reads
DISP={
's1':'Tohle je nový web, který jsme udělali pro grafika filip.vizual.',
's2':'Hned po otevření modrá plocha v jeho barvách, logo a ukázky plakátů.',
's3':'Níž je galerie prací. Stačí ťuknout na plakát a otevře se přes celou obrazovku.',
's4':'Dál přehled, co pro firmy dělá. Plakáty, loga a příspěvky na Instagram.',
's5':'A na konci kontakt, aby mu zákazník mohl hned napsat.',
's6':'Jednoduchý, čistý web, který vypadá skvěle na mobilu i na počítači.',
's7':'Web navrhla a vytvořila firma Marik Media CZ.',
's8':'Chcete také takovouhle webovku? Mrkněte na marikmedia.cz',
}
GAP={'s2':0.3,'s3':0.35,'s4':0.35,'s5':0.35,'s6':0.35,'s7':0.5,'s8':0.35}
def wav(p):
    r=subprocess.run(['ffmpeg','-v','error','-i',p,'-ac','1','-ar',str(SR),'-f','f32le','-'],capture_output=True,check=True)
    return np.frombuffer(r.stdout,np.float32).copy()
def norm(w): return re.sub(r'[^\wáčďéěíňóřšťúůýž]','',w.lower())
t=0.25; segs={}; out=[]
for k in ORDER:
    a=wav(f'{A}/vo/{k}.mp3'); st=json.load(open(f'{A}/vo/{k}.stt.json',encoding='utf-8'))
    ws=[w for w in st['words'] if w['type']=='word']
    s0=max(0,ws[0]['start']-0.08); e0=min(len(a)/SR,ws[-1]['end']+0.25)
    # shorten inner pauses > 0.6s
    pieces=[];last=s0;cuts=[]
    for i in range(len(ws)-1):
        g0,g1=ws[i]['end'],ws[i+1]['start']
        if g1-g0>0.6: cuts.append((g0+0.2,g1-0.3))
    def mapt(x):
        d=s0
        for c0,c1 in cuts:
            if x>=c1: d+=c1-c0
            elif x>c0: d+=x-c0
        return x-d
    for c0,c1 in cuts: pieces.append(a[int(last*SR):int(c0*SR)]); last=c1
    pieces.append(a[int(last*SR):int(e0*SR)])
    b=pieces[0]
    for pc in pieces[1:]:
        n=int(.02*SR); f=np.linspace(0,1,n); b=np.concatenate([b[:-n],b[-n:]*(1-f)+pc[:n]*f,pc[n:]])
    if k!='s1': t+=GAP[k]
    script=DISP[k].split(); sn=[norm(w) for w in script]; tn=[norm(w['text']) for w in ws]
    times=[None]*len(script)
    for blk in difflib.SequenceMatcher(None,sn,tn,autojunk=False).get_matching_blocks():
        for j in range(blk.size): w=ws[blk.b+j]; times[blk.a+j]=(t+mapt(w['start']),t+mapt(w['end']))
    known=[i for i,x in enumerate(times) if x]
    for i in range(len(times)):
        if times[i] is None:
            prv=max([j for j in known if j<i],default=None); nxt=min([j for j in known if j>i],default=None)
            a0=times[prv][1] if prv is not None else t; a1=times[nxt][0] if nxt is not None else t+len(b)/SR-0.2
            cnt=(nxt if nxt is not None else len(times))-(prv if prv is not None else -1)-1; idx=i-(prv if prv is not None else -1)
            d=(a1-a0)/cnt; times[i]=(a0+d*(idx-1),a0+d*idx)
    um=[script[i] for i in range(len(script)) if i not in known]
    if um: print('INTERP',k,um)
    segs[k]={'s':t,'e':t+len(b)/SR,'w':[{'t':script[i],'s':round(times[i][0],3),'e':round(times[i][1],3)} for i in range(len(script))]}
    out.append((t,b)); t+=len(b)/SR
TOTAL=t+1.5
N=int(TOTAL*SR)+SR; nar=np.zeros(N,np.float32)
for t0,b in out: i=int(t0*SR); nar[i:i+len(b)]+=b
# subtitle chunks (max ~3 words / 18 chars, break at punctuation)
def clean(w): return w.rstrip(',.') if not w.endswith('.cz') else w
chunks=[]
for k in ORDER:
    cur=[]
    def flush():
        global cur
        if cur: chunks.append({'s':cur[0]['s'],'e':cur[-1]['e'],'w':[{'t':clean(w['t']),'s':w['s'],'e':w['e']} for w in cur]})
        cur=[]
    for w in segs[k]['w']:
        if cur and (len(' '.join(x['t'] for x in cur+[w]))>18 or len(cur)>=3): flush()
        cur.append(w)
        if re.search(r'[.,?!]$',w['t']) and not w['t'].endswith('.cz'): flush()
    flush()
for i in range(len(chunks)-1): chunks[i]['e']=min(chunks[i]['e']+0.25,chunks[i+1]['s']-0.03)
chunks[-1]['e']=TOTAL-0.3
def W(k,pref):
    for w in segs[k]['w']:
        if norm(w['t']).startswith(pref): return w['s']
    raise Exception(k+pref)
S={k:segs[k]['s'] for k in ORDER}; E={k:segs[k]['e'] for k in ORDER}
tap=W('s3','ťuknout')
scroll=[{'t':0,'y':0},{'t':S['s2']+0.2,'y':0,'hold':1},{'t':E['s2'],'y':300},
 {'t':S['s3']-0.1,'y':300,'hold':1},{'t':S['s3']+1.2,'y':840},
 {'t':S['s4']-0.2,'y':840,'hold':1},{'t':S['s4']+1.1,'y':1925},{'t':E['s4'],'y':2240,'lin':1},
 {'t':S['s5']-0.1,'y':2240,'hold':1},{'t':S['s5']+1.1,'y':2700},
 {'t':S['s6']+0.1,'y':2700,'hold':1},{'t':E['s6']+0.2,'y':0}]
ev=[{'t':S['s3']-0.25,'a':'tapAt','sel':'.btn.ghost'},{'t':tap-0.15,'a':'tapAt','sel':'card','i':0},{'t':tap+0.05,'a':'open','i':0},
 {'t':tap+1.5,'a':'tap','x':352,'y':38},{'t':tap+1.6,'a':'close'},
 {'t':tap+1.95,'a':'tapAt','sel':'card','i':1},{'t':tap+2.15,'a':'open','i':1},
 {'t':max(tap+3.4,S['s4']-0.55),'a':'tap','x':352,'y':38},{'t':max(tap+3.5,S['s4']-0.45),'a':'close'},
 {'t':S['s5']+1.6,'a':'mm'}]
PHONE_END=S['s7']-0.1
#json.dump({'dur':PHONE_END+0.6,'scroll':scroll,'events':ev},open('/home/user/fv/tl.json','w'))
#json.dump({'chunks':chunks,'segs':segs,'total':TOTAL,'endcard':PHONE_END,'sel':W('s5','kontakt')},open('/home/user/fv/data.json','w'),ensure_ascii=False)
# music bed (quiet, ducked)
mix=nar.copy()
try:
    mus=wav(f'{A}/music.mp3')
    while len(mus)<N: mus=np.concatenate([mus,mus])
    mus=mus[:N]; mus[:int(.5*SR)]*=np.linspace(0,1,int(.5*SR)); fe=int((TOTAL-1.2)*SR); mus[fe:]*=np.linspace(1,0,N-fe)
    v=np.abs(nar); hop=1024; ve=np.array([v[i:i+hop].max() for i in range(0,N,hop)])
    ve=np.convolve(ve>0.02,np.ones(16)/16,'same'); g=0.22-0.13*np.clip(ve*1.5,0,1)
    mix+=mus*np.repeat(g,hop)[:N]
except Exception as e: print('NO MUSIC',e)
pk=np.max(np.abs(mix)); mix=mix/max(pk,1)*0.95
mix.astype(np.float32).tofile(os.path.join(OUT,'mix.f32'))
subprocess.run(['ffmpeg','-y','-v','error','-f','f32le','-ar',str(SR),'-ac','1','-i',os.path.join(OUT,'mix.f32'),'-t',str(TOTAL),'-af','loudnorm=I=-14:TP=-1.5:LRA=11','-ar','44100','-c:a','pcm_s16le',os.path.join(OUT,'mix.wav')],check=True)
print('TOTAL',round(TOTAL,2)); [print(k,round(S[k],2),round(E[k],2)) for k in ORDER]

import urllib.request
SILENT_URL='https://raw.githubusercontent.com/marikmedia/marikmedia.github.io/1be17d484e09cbe32b860e8e704eac56e9a84328/tmp-fv/silent.mp4'
sv=os.path.join(OUT,'silent.mp4'); urllib.request.urlretrieve(SILENT_URL,sv)
fin=os.path.join(OUT,'filip-vizual-reels.mp4')
subprocess.run(['ffmpeg','-y','-v','error','-i',sv,'-i',os.path.join(OUT,'mix.wav'),'-map','0:v','-map','1:a','-c:v','copy','-c:a','aac','-b:a','160k','-shortest','-movflags','+faststart',fin],check=True)
print('FINAL',fin,os.path.getsize(fin))
