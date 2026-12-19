"""使用临时目录检验本项目 SQLite 读写。按 README 准备依赖及所需权重后单独运行。"""
from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory
import os
import sqlite3


def check(tmp):
    os.environ["SAIG_DATA_ROOT"] = str(tmp)
    import base64
    from io import BytesIO
    from PIL import Image
    buf=BytesIO()
    Image.new("RGB",(128,128),(0,75,170)).save(buf,format="PNG")
    encoded=base64.b64encode(buf.getvalue()).decode("ascii")
    from library import Archive
    store=Archive(tmp,empty=True)
    saved=store.add(dict(consent=True,image=encoded,point="A"))
    assert store.state()["total"]==1
    query=store.search(dict(consent=True,image=encoded))
    reopened=Archive(tmp,empty=True)
    assert saved["id"] in reopened.items and reopened.read(query["id"])["id"]==query["id"]
    with closing(sqlite3.connect((tmp / "import-only.sqlite").as_uri()+"?mode=ro",uri=True)) as db:
        assert db.execute("PRAGMA integrity_check").fetchall() == [("ok",)]
        assert db.execute("PRAGMA foreign_key_check").fetchone() is None


if __name__ == "__main__":
    if not __debug__:
        raise RuntimeError("请勿使用 Python 优化模式执行检查。")
    with TemporaryDirectory() as directory:
        check(Path(directory))
    print("SQLite 07 临时库读写、重读和完整性检查通过")
