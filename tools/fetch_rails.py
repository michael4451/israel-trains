"""Download Israeli rails (OpenStreetMap data) from Overture Maps: fetch_rails.py rails.json
Needs: pip install pyarrow shapely"""
import sys,re,json,struct,io,collections,time,urllib.request,concurrent.futures as cf
import pyarrow.parquet as pq, pyarrow as pa, pyarrow.compute as pc, shapely
B='https://overturemaps-us-west-2.s3.us-west-2.amazonaws.com/'
ls=lambda q:urllib.request.urlopen(B+'?list-type=2&'+q,timeout=40).read().decode()
rel=sorted(x for x in re.findall('<Prefix>([^<]+)',ls('prefix=release/&delimiter=/')) if x!='release/')[-1];print(rel)
x=ls('prefix='+rel+'theme=transportation/type=segment/')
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
W,S,E,N=34.2,29.4,35.75,33.4
def one(kn):
    f=pq.ParquetFile(F(*kn));m=f.metadata;ix={m.schema.column(i).path:i for i in range(m.num_columns)};g=[]
    st=lambda r,p:m.row_group(r).column(ix[p]).statistics
    for r in range(m.num_row_groups):
        if st(r,'bbox.xmin').min<=E and st(r,'bbox.xmax').max>=W and st(r,'bbox.ymin').min<=N and st(r,'bbox.ymax').max>=S:g.append(r)
    out=[]
    for r in g:
        t=f.read_row_group(r,columns=['id','geometry','subtype','class','bbox','rail_flags','sources'])
        b=t['bbox'].combine_chunks();q=lambda n:b.field(n)
        k=pc.and_(pc.equal(t['subtype'],'rail'),pa.chunked_array([pc.and_(pc.and_(pc.less(q('xmin'),E),pc.greater(q('xmax'),W)),pc.and_(pc.less(q('ymin'),N),pc.greater(q('ymax'),S)))]))
        out+=t.filter(k).to_pylist()
    return len(g),out
R=[];ng=0
with cf.ThreadPoolExecutor(12) as ex:
    for n,o in ex.map(one,keys):R+=o;ng+=n
print(ng,'groups',len(R),'segments',collections.Counter(r['class'] for r in R))
print(collections.Counter(str(sorted(v for f in(r['rail_flags'] or []) for v in f['values'])) for r in R).most_common(12))
json.dump([dict(id=r['id'],cls=r['class'],flags=r['rail_flags'],rec=[s.get('record_id') for s in r['sources']],g=list(shapely.from_wkb(r['geometry']).coords)) for r in R],open(sys.argv[1],'w'));print(rel)
