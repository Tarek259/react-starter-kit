import hashlib,json,secrets,subprocess,time,urllib.request,urllib.error,uuid
base="https://ai-sales-mdp-stg-worker.mohamedtarik997.workers.dev"
config="services/sales-worker/wrangler.staging.jsonc"
def sql(db,query):
 p=subprocess.run(["npx","--yes","wrangler","d1","execute",db,"--remote","--config",config,"--command",query,"--json"],capture_output=True,text=True)
 if p.returncode: raise RuntimeError("D1 command failed: "+p.stderr[-500:])
def req(path,token,body=None):
 headers={"Authorization":"Bearer "+token,"User-Agent":"Mozilla/5.0 AI-Sales-Staging-Smoke/1.0"}
 if body is not None: headers["Content-Type"]="text/plain"
 request=urllib.request.Request(base+path,data=None if body is None else body.encode(),headers=headers)
 try:
  with urllib.request.urlopen(request,timeout=30) as response: return response.status,json.load(response)
 except urllib.error.HTTPError as e:
  raw=e.read().decode(errors="replace")
  try: return e.code,json.loads(raw)
  except ValueError:
   print("HTTP error response:",e.code,raw[:180],flush=True)
   return e.code,{}
suffix=uuid.uuid4().hex[:10]
orgA="stga"+suffix; orgB="stgb"+suffix
storeA="sa"+suffix; storeB="sb"+suffix
tokens=[secrets.token_urlsafe(32) for _ in range(4)]
hashes=[hashlib.sha256(t.encode()).hexdigest() for t in tokens]
expiry=int(time.time())+600
registry="ai-sales-mdp-stg-registry"
document=None
try:
 sql(registry,f"INSERT INTO organizations VALUES ('{orgA}','TENANT_A','active'),('{orgB}','TENANT_B','active'); INSERT INTO stores VALUES ('{storeA}','{orgA}','active'),('{storeB}','{orgB}','active');")
 for h,store,scope in zip(hashes,[storeA,storeA,storeB,storeB],["knowledge:write","knowledge:read","knowledge:write","knowledge:read"]):
  sql(registry,f"INSERT INTO sessions VALUES ('{h}','{store}',{expiry},0,'{scope}')")
 status,data=req("/v1/knowledge",tokens[0],"سياسة الاسترجاع: يمكن استرجاع القميص القطني خلال أربعة عشر يومًا بشرط عدم الاستخدام.")
 assert status==202,("upload",status,data)
 document=data["document_id"]
 print("Upload accepted",flush=True)
 found=False
 for attempt in range(40):
  status,data=req("/v1/knowledge/search",tokens[1],"ما مدة استرجاع القميص القطني؟")
  if status==200 and data.get("results"):
   found=True;break
  time.sleep(3)
 print("Semantic search:",status,"matches:",len(data.get("results",[])),flush=True)
 assert found,"semantic indexing did not become visible"
 status,other=req("/v1/knowledge/search",tokens[3],"ما مدة استرجاع القميص القطني؟")
 assert status==200 and not other.get("results"),("isolation",status,other)
 print("Cross-tenant isolation passed",flush=True)
 vector_id=document+":0"
 def vector_exists():
  p=subprocess.run(["npx","--yes","wrangler","vectorize","get-vectors","ai-sales-mdp-stg-knowledge","--ids",vector_id],capture_output=True,text=True)
  if p.returncode: raise RuntimeError("Vector lookup failed")
  return vector_id in p.stdout
 assert vector_exists(),"vector not found before deletion"
 status,_=req("/v1/knowledge/delete",tokens[0],document)
 assert status==200,("delete",status)
 status,data=req("/v1/knowledge/search",tokens[1],"مدة استرجاع القميص")
 assert status==200 and not data.get("results"),("post-delete",status)
 print("Delete and retrieval suppression passed",flush=True)
 for attempt in range(40):
  if not vector_exists(): break
  time.sleep(3)
 else: raise RuntimeError("Vector still present after deletion")
 print("Vectorize physical lookup confirms removal",flush=True)
finally:
 if document:
  try: req("/v1/knowledge/delete",tokens[0],document)
  except Exception: pass
 sql(registry,f"DELETE FROM sessions WHERE store_id IN ('{storeA}','{storeB}'); DELETE FROM stores WHERE id IN ('{storeA}','{storeB}'); DELETE FROM organizations WHERE id IN ('{orgA}','{orgB}');")
