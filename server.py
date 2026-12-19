"""#07 standalone loopback HTTP server. All assets and inference stay local."""
from __future__ import annotations
import argparse
import json
import os
import re
import socket
import sys
import threading
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit, parse_qs
from library import ROOT, WEB, Archive, dump

MAX_PAYLOAD = 14*1024*1024
STATIC={"/":("index.html","text/html; charset=utf-8"),
        "/app.js":("app.js","text/javascript; charset=utf-8"),
        "/style.css":("style.css","text/css; charset=utf-8"),
        "/map.svg":("map.svg","image/svg+xml"),
        "/favicon.svg":("favicon.svg","image/svg+xml")}


class Loopback(ThreadingHTTPServer):
    allow_reuse_address=False
    daemon_threads=True
    def server_bind(self):
        if hasattr(socket,"SO_EXCLUSIVEADDRUSE"):
            self.socket.setsockopt(socket.SOL_SOCKET,socket.SO_EXCLUSIVEADDRUSE,1)
        super().server_bind()


class Handler(BaseHTTPRequestHandler):
    server_version="Trace07"
    sys_version=""
    timeout=12
    def log_message(self, *args): pass
    def respond(self,data,code=200,mime="application/json; charset=utf-8",download=None):
        body=data if isinstance(data,bytes) else dump(data).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type",mime)
        self.send_header("Content-Length",str(len(body)))
        self.send_header("X-Content-Type-Options","nosniff")
        self.send_header("Referrer-Policy","no-referrer")
        self.send_header("Cross-Origin-Resource-Policy","same-origin")
        self.send_header("Cache-Control","no-store")
        self.send_header("Content-Security-Policy","default-src 'self'; img-src 'self' blob: data:; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'none'")
        self.send_header("Permissions-Policy","camera=(), microphone=(), geolocation=()")
        if download:self.send_header("Content-Disposition",'attachment; filename="'+download+'"')
        self.end_headers()
        self.wfile.write(body)

    def safe(self):
        host=self.headers.get("Host","").lower()
        origin=self.headers.get("Origin")
        return host in (f"127.0.0.1:{self.server.server_port}",f"localhost:{self.server.server_port}") and (
          not origin or origin==f"http://{host}") and self.headers.get("Sec-Fetch-Site") not in ("cross-site","same-site")

    def handle_route(self):
        if not self.safe():
            return self.respond(dict(ok=False,error="仅允许本机同源请求"),403)
        app=self.server.app
        url=urlsplit(self.path)
        p=url.path
        if self.command=="GET":
            if p in STATIC:
                path,mime=STATIC[p]
                return self.respond((WEB/path).read_bytes(),mime=mime)
            ordering=re.fullmatch(r"/api/review-order/([0-9a-f]{32})",p)
            if ordering:
                requested=parse_qs(url.query).get("revision",[])
                if len(requested)!=1 or not re.fullmatch(r"[0-9]{1,9}",requested[0]):
                    raise ValueError("需要有效的复核版本号")
                from review_order import review_order
                return self.respond(review_order(app,ordering.group(1),int(requested[0])))
            if p=="/api/state":
                return self.respond(app.state())
            if p=="/api/health":
                return self.respond(dict(ok=True,service="trace07",version="1.2.0",count=len(app.bank)))
            if p=="/api/benchmark":
                path=WEB/"benchmark.json"
                return self.respond(path.read_bytes() if path.is_file() else dict(status="未验证"))
            if re.fullmatch(r"/img/[0-9a-f]{64}",p):
                return self.respond(app.media(p.split("/")[-1]),mime="image/jpeg")
            hit=re.fullmatch(r"/api/(focus|record|pred|export)/([0-9a-f]{32})",p)
            if hit:
                name,key=hit.groups()
                if name=="focus":return self.respond(app.focus(key),mime="image/png")
                if name=="record":return self.respond(app.read(key,parse_qs(url.query).get("extra")==["1"]))
                if name=="pred":return self.respond(app.predict(key),download="automatic-07.json")
                return self.respond(app.export(key),download="review-07.json")
        elif self.command=="POST":
            methods={"/api/search":app.search,"/api/import":app.add,"/api/review":app.review,
                     "/api/timing":app.record_latency,"/api/clear":app.clear}
            if p in methods:
                if self.headers.get_content_type()!="application/json" or self.headers.get("Transfer-Encoding"):
                    return self.respond(dict(ok=False,error="仅接受定长 JSON"),415)
                n=int(self.headers.get("Content-Length","-1"))
                if not 0<n<=MAX_PAYLOAD:
                    return self.respond(dict(ok=False,error="请求体过大或为空"),413)
                buf=self.rfile.read(n)
                if len(buf)!=n:raise ValueError("请求不完整")
                try:
                    req=json.loads(buf.decode("utf-8"))
                except (ValueError,RecursionError) as exc:
                    raise ValueError("请求不是有效 JSON") from exc
                if not isinstance(req,dict):
                    raise ValueError("需要单个 JSON 对象")
                return self.respond(methods[p](req))
        raise KeyError

    def dispatch(self):
        try:self.handle_route()
        except KeyError:self.respond(dict(ok=False,error="记录或图片不存在，请刷新"),404)
        except (ValueError,TypeError,OverflowError) as e:self.respond(dict(ok=False,error=str(e)[:145]),400)
        except (BrokenPipeError,ConnectionResetError,TimeoutError):pass
        except Exception as exc:
            print("本地处理失败",type(exc).__name__,flush=True)
            self.respond(dict(ok=False,error="本次处理失败，请核对环境后重试"),500)
    do_GET=dispatch
    do_POST=dispatch


def bind(port):
    for attempt in range(21):
        try:
            return Loopback(("127.0.0.1",port if not attempt else 0),Handler)
        except OSError as exc:
            if exc.errno not in (98,10013,10048):raise
    raise RuntimeError("未找到空闲本地端口")


def main():
    parser=argparse.ArgumentParser(description="轨迹溯源 · 仅本地离线")
    parser.add_argument("--port",type=int,default=27907)
    parser.add_argument("--runtime",type=Path,default=Path(os.getenv("SAIG07_RUNTIME",ROOT/"runtime")))
    parser.add_argument("--no-open",action="store_true")
    parser.add_argument("--check",action="store_true")
    parser.add_argument("--empty",action="store_true",help="仅使用手动导入的本机图库")
    args=parser.parse_args()
    if not 0<=args.port<=65535:parser.error("无效端口")
    if args.check:
        store=Archive(args.runtime,args.empty)
        s=store.state()
        print(dump({k:s[k] for k in ["ok","version","provider","model","sha256","total","point_counts","model_ms","index_ms","startup_ms"]}))
        return
    with bind(args.port) as server:
        print("正在校验本地权重与样例，首次运行将建立外观索引…",flush=True)
        server.app=Archive(args.runtime,args.empty)
        url=f"http://127.0.0.1:{server.server_port}/"
        print(f"READY {url} 索引 {len(server.app.bank)} 张 · {server.app.startup_ms:.1f} ms",flush=True)
        if not args.no_open:
            threading.Timer(.3,lambda:webbrowser.open(url)).start()
        try:server.serve_forever()
        except KeyboardInterrupt:pass


if __name__=="__main__":
    try:main()
    except Exception as exc:
        print(f"启动失败 · {exc}",file=sys.stderr,flush=True)
        raise SystemExit(1)

