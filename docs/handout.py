"""Build the two-sided meeting handout after npm run build.
Maintainer-only. Python, fonttools, brotli, reportlab and pypdf.
The fonts and sound waveform come from the already packaged app.
"""
from pathlib import Path
from io import BytesIO
from array import array
from math import sqrt
import sys
import re

ROOT = Path(__file__).resolve().parents[1]
if (ROOT / ".scratch/pdf-tools").is_dir():
    sys.path.insert(0, str(ROOT / ".scratch/pdf-tools"))
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont as Embedded
from reportlab.pdfgen.canvas import Canvas
from reportlab.lib.colors import HexColor
from reportlab.lib.pagesizes import A4
from pypdf import PdfReader

def font(key, family, weight=None):
    variant="wght" if weight else "400"
    f = TTFont(next((ROOT / "dist/assets").glob(family+"-latin-"+variant+"-normal-*.woff2")))
    if weight:
        f = instantiateVariableFont(f, {"wght":weight})
    f.flavor = None
    f["name"].setName("VW"+key, 6, 3, 1, 1033)
    buf = BytesIO()
    f.save(buf)
    buf.seek(0)
    pdfmetrics.registerFont(Embedded(key, buf))

font("Book", "ibm-plex-sans", 420)
font("Medium", "ibm-plex-sans", 600)
font("Bold", "ibm-plex-sans", 680)
font("Serif", "source-serif-4", 520)
font("Mono", "ibm-plex-mono")

w,h=A4
left,right=40,w-40
ink="#222522"
green="#225B45"
muted="#525C57"
line="#CBD1CB"
orange="#EF501C"
paper="#FCFBF8"
out=ROOT / "artifacts/Voxworks-meetings.pdf"
out.parent.mkdir(exist_ok=True)
page=Canvas(str(out),pagesize=A4,pageCompression=1,invariant=1)
page.setTitle("Voxworks Studio  /  Mødenoter  /  Meeting notes")
page.setAuthor("Voxworks Studio")
page.setSubject("Dansk og engelsk  /  Danish and English")

def put(x,y,text,face="Book",size=11,color=ink,align="left",limit=None):
    length=pdfmetrics.stringWidth(text,face,size)
    assert length <= (limit if limit else right-x+1 if align=="left" else x-left+1), (text,length)
    page.setFillColor(HexColor(color))
    page.setFont(face,size)
    (page.drawString if align=="left" else page.drawRightString)(x,h-y,text)

def rule(x,y,r,color=line,stroke=.7):
    page.setStrokeColor(HexColor(color))
    page.setLineWidth(stroke)
    page.line(x,h-y,r,h-y)

def para(x,y,text,size=11,step=15,width=None,face="Book",color=ink):
    available = width or right-x
    parts=[]
    for word in text.split():
        trial=" ".join(parts+[word])
        if pdfmetrics.stringWidth(trial,face,size)>available:
            put(x,y," ".join(parts),face,size,color,limit=available)
            parts=[]
            y+=step
        parts.append(word)
    put(x,y," ".join(parts),face,size,color,limit=available)
    return y

def logo(x,y):
    page.setLineCap(1)
    page.setLineWidth(3.2)
    page.setStrokeColor(HexColor(orange))
    for ix,u,v in [(5,10,20),(14,13,31),(24,22,40),(34,13,31),(43,5,20)]:
        page.line(x+ix*.5,h-y-u*.5,x+ix*.5,h-y-v*.5)
    page.setLineCap(0)
    put(x+32,y+17,"Voxworks Studio","Bold",15.6)

# Downsample the amplitude envelope of the two credited FLEURS recordings.
pcm=array("h",(ROOT/"src/samples/soundcheck.pcm.bin").read_bytes())
if sys.byteorder!="little":
    pcm.byteswap()
assert len(pcm)==317440

def tape(da):
    page.setFillColor(HexColor(ink))
    page.roundRect(left,h-231,right-left,72,10,stroke=0,fill=1)
    put(left+16,180,"LYDPRØVE" if da else "SOUNDCHECK","Medium",9.6,paper)
    put(right-16,180,"19,84 s" if da else "19.84 s","Mono",9.5,paper,"right")
    n=160
    page.setLineWidth(1.62)
    page.setLineCap(1)
    for i in range(n):
        frag=pcm[i*len(pcm)//n:(i+1)*len(pcm)//n]
        peak=max(abs(k) for k in frag)
        val=.4+14*sqrt(peak/14746)
        x=left+17+i*(right-left-34)/(n-1)
        page.setStrokeColor(HexColor("#FF7341" if peak>200 else "#83918A"))
        page.line(x,h-204-val,x,h-204+val)
    page.setLineCap(0)

def step(i,y,heading,body):
    put(left,y,str(i).zfill(2),"Mono",13,green)
    put(left+36,y,heading,"Medium",14)
    last=para(left+36,y+20,body,11.4,15.2)
    assert last-y < 67,(last-y,body)

for da in [True,False]:
    def pick(d,e):
        return d if da else e
    page.setFillColor(HexColor(paper))
    page.rect(0,0,w,h,fill=1,stroke=0)
    logo(left,25)
    put(right,40,pick("DANSK    /    PRØVEVERSION","ENGLISH    /    PREVIEW"),"Mono",9.3,green,"right")
    rule(left,59,right)
    put(left,101,pick("Fra tale til mødenoter","From speech to meeting notes"),"Serif",31)
    put(left,127,pick("Seks sprog på din computer. Prøv dansk og engelsk uden en konto.",
                      "Six languages on your laptop. Try Danish and English without an account."),"Book",12.6,muted)
    tape(da)
    put(left,247,pick("Start i den godkendte demomappe","Start in the approved demo folder"),"Book",10,muted)
    put(right,247,r"node .\demo.mjs","Mono",10.2,green,"right")
    rule(left,264,right)
    step(1,291,pick("Lyt uden at tænde mikrofonen","Listen with the microphone off"),
         pick("Vælg Diktér > Mødeopsætning > Lydprøve > Afspil prøve. To personer læser den samme pointe på dansk og engelsk. Følg med i teksten, mens computeren genkender ordene. Lydprøven gemmer ingen noter.",
              "Choose Dictate > Meeting setup > Soundcheck > Play sample. Two people read the same idea in Danish and English. Watch the words appear as the laptop processes the sound. Soundcheck saves no notes."))
    step(2,384,pick("Gør ordene klar til mødet","Prepare the meeting vocabulary"),
         pick("Slå Dansk + engelsk til i Mødeopsætning. Vælg Bank og finans eller IT og sikkerhed. Brug Vælg fra dagsorden til at prioritere op til 12 navne og fagudtryk. Vælg Gem. Hold en pause ved sprogskift, eller vælg DA eller EN.",
              "In Meeting setup, enable Danish + English. Select Banking or IT & security. Use Pick from agenda to prioritise up to 12 names or terms. Choose Save. Pause between languages or lock DA or EN for a short response."))
    step(3,477,pick("Tjek det, I faktisk aftalte","Check what was actually agreed"),
         pick("Indsæt eksemplet nedenfor i et nyt dokument. Vælg Mødegennemgang og derefter Beslutningsord. Læg mærke til ordet »ikke«. Markér hele sætningen, og vælg Opret note. Originalen er stadig i Dokumenter.",
              "Paste the example below into a new document. Open Meeting review and choose Decision cues. Notice the word “not”. Select the full sentence and choose Create note. The original remains in Documents."))
    page.setFillColor(HexColor("#E9EEE7"))
    page.roundRect(left,h-621,right-left,66,8,fill=1,stroke=0)
    put(left+15,575,pick("FIKTIVT EKSEMPEL","FICTIONAL EXAMPLE"),"Mono",8.5,green)
    put(left+15,603,pick("Vi har ikke godkendt ændringen på 2,75 procent.",
                         "We have not approved the 2.75 percent change."),"Serif",17.1)
    put(left,653,pick("Før du optager i Teams","Before recording in Teams"),"Medium",14)
    bottom=para(left,673,pick(
        "Følg bankens regler, og få deltagernes tilladelse. Vælg Mikrofon + systemlyd og del lyden fra Teams-fanen. Brug et headset. Voxworks følger ikke Teams-knappen til at slå mikrofonen fra. Tjek navne, beløb og aftaler med deltagerne.",
        "Follow bank policy and get participants’ permission. Choose Mic + system audio and share the Teams tab with sound. Wear headphones. Muting Teams leaves the Voxworks mic active. Check names, amounts and commitments with the speakers."),11.2,15)
    assert bottom<=725
    rule(left,744,right)
    put(left,764,pick("Dokumenter gemmes lokalt som standard. Lyd gemmes kun, hvis du vælger det.",
                      "Documents save locally by default. Audio retention is opt-in."),"Medium",10.5,green)
    put(left,788,pick("Lydbølge fra FLEURS, Conneau m.fl. (2022). To klip med justeret lydstyrke og indsat pause.",
                      "Waveform from FLEURS, Conneau et al. (2022). Two clips levelled and joined with silence."),"Book",8.4,muted)
    page.linkURL("https://huggingface.co/datasets/google/fleurs",(left,h-792,right-95,h-778),relative=0)
    put(left,802,"CC BY 4.0   /   creativecommons.org/licenses/by/4.0/","Mono",8,muted)
    page.linkURL("https://creativecommons.org/licenses/by/4.0/",(left,h-806,left+260,h-792),relative=0)
    put(right,802,"01 / 02" if da else "02 / 02","Mono",8.7,green,"right")
    page.showPage()
page.save()
check=PdfReader(str(out))
assert len(check.pages)==2
for i,need in enumerate(["Mødegennemgang","Meeting review"]):
    body=check.pages[i].extract_text()
    assert need in body and r"node .\demo.mjs" in body
    assert len(body)>1000 and not re.search(r"[\ufffd\x00]",body)
print(out, out.stat().st_size)
