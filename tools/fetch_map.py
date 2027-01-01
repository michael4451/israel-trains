"""Download map background layers (OpenStreetMap data) from Overture Maps.
  fetch_map.py roads|areas|land|water|places out.json
Needs: pip install pyarrow shapely"""
import sys,re,json,struct,io,collections,time,urllib.request,concurrent.futures as cf
import pyarrow.parquet as pq, pyarrow.compute as pc, shapely, shapely.geometry
B='https://overturemaps-us-west-2.s3.us-west-2.amazonaws.com/'
ls=lambda q:urllib.request.urlopen(B+'?list-type=2&'+q,timeout=40).read().decode()
rel=sorted(x for x in re.findall('<Prefix>([^<]+)',ls('prefix=release/&delimiter=/')) if x!='release/')[-1];print(rel)
KIND={'roads':('theme=transportation/type=segment/',['class','subtype'],lambda r:r['subtype']=='road' and r['class'] in('motorway','trunk','primary','secondary','tertiary')),
 'areas':('theme=base/type=land_use/',['class','subtype'],lambda r:r['subtype'] in('residential','developed','park','golf','recreation','education','medical','military') or r['class'] in('residential','park','nature_reserve','industrial','commercial','retail')),
 'land':('theme=base/type=land/',['class','subtype'],lambda r:r['subtype'] in('forest','land')),
 'water':('theme=base/type=water/',['class','subtype'],lambda r:r['subtype'] in('ocean','lake','reservoir','pond','water','human_made')),
 'places':('theme=divisions/type=division/',['subtype','class','names','population'],lambda r:r['subtype'] in('locality','localadmin'))}
prefix,cols,want=KIND[sys.argv[1]]
x=ls('prefix='+rel+prefix)
keys=list(zip(re.findall('<Key>([^<]+)',x),map(int,re.findall('<Size>([^<]+)',x))));print(len(keys),'files')
class F(io.RawIOBase):
    def __init__(s,k,n):s.k,s.n,s.p=k,n,0
    def seekable(s):return True
    def readable(s):return True
    def tell(s):return s.p
    def seek(s,o,w=0):s.p=o if w==0 else s.p+o if w==1 else s.n+o;return s.p
    def read(s,n=-1):
        if n<0:n=s.n-s.p
        if n==0:return b''
        for i in range(4):
            try:d=urllib.request.urlopen(urllib.request.Request(B+s.k,headers={'Range':f'bytes={s.p}-{s.p+n-1}'}),timeout=60).read();break
            except Exception:
                if i==3:raise
                time.sleep(1+i)
        s.p+=len(d);return d
W,S,E,N=33.9,29.3,35.95,33.6
if prefix.endswith('water/'):W,S,E,N=32.3,28.4,37.6,34.6      # the sea reaches past the rest of the map
def one(kn):
    f=pq.ParquetFile(F(*kn));m=f.metadata;ix={m.schema.column(i).path:i for i in range(m.num_columns)};out=[];n=0
    for r in range(m.num_row_groups):
        st=lambda p:m.row_group(r).column(ix[p]).statistics
        if not(st('bbox.xmin').min<=E and st('bbox.xmax').max>=W and st('bbox.ymin').min<=N and st('bbox.ymax').max>=S):continue
        n+=1;t=f.read_row_group(r,columns=['geometry','bbox']+cols);b=t['bbox'].combine_chunks();q=b.field
        k=pc.and_(pc.and_(pc.less(q('xmin'),E),pc.greater(q('xmax'),W)),pc.and_(pc.less(q('ymin'),N),pc.greater(q('ymax'),S)))
        for r_ in t.filter(k).select(['geometry']+cols).to_pylist():
            if want(r_):
                g=shapely.from_wkb(r_.pop('geometry'));g=g if g.geom_type=='Point' or g.length<1 else shapely.clip_by_rect(g,W,S,E,N)
                if not g.is_empty:r_['g']=shapely.geometry.mapping(g);out.append(r_)
    return n,out
R=[];ng=0
with cf.ThreadPoolExecutor(8) as ex:
    for n,o in ex.map(one,keys):R+=o;ng+=n
print(ng,'groups',len(R),collections.Counter((r['subtype'],r['class']) for r in R).most_common(14))
json.dump(R,open(sys.argv[2],'w'),ensure_ascii=False)
