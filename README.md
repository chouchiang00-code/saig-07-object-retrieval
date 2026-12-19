# SAIG 07 · 四点位物品外观检索

[SQLite 数据库版启动与数据说明](DATABASE.md)

根据框选的物品检索相似外观，并把候选结果按模拟点位和时间排列。相似物品容易混淆，不能据此判断人员身份或真实行踪。

公开源码基于 v1.2.0，界面版本 2.0。仅使用获授权的静态图片，禁止接入真实监控、识别人脸或比对身份。结果只供人工复核，不能用于自动处置。

## 模型准备

下载 [Chinese-CLIP ViT-B/16 的 INT8 ONNX 版本](https://huggingface.co/Xenova/chinese-clip-vit-base-patch16/blob/f26904860903e70e050b8f48255e5f48401816e9/onnx/model_quantized.onnx)，放到 saig-models/chinese-clip-vit-base-patch16/model_quantized.onnx。也可用 SAIG_MODEL_ROOT 指定 saig-models 的位置。SHA-256 为 a2c2849329eafb24100acec5a9421a39f8cb445296444c5c98855b69e5e7a751。

## 本机启动

在 Windows x64 上使用 CPython 3.12。安装依赖和准备模型后可断网使用。在仓库根目录打开 PowerShell，执行以下命令。

~~~powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe -B -X utf8 server.py --check
.\.venv\Scripts\python.exe -B -X utf8 server.py --port 27907
~~~

打开 [本机工作台](http://127.0.0.1:27907/)。端口占用时以终端显示的地址为准。按 Ctrl+C 停止服务。自检用于验证运行环境，不评估识别效果。

公开版默认空图库。先拖入一张不含人员的物品图，框选物品并勾选图片授权声明。点击「新增图库图片」，填写模拟点位与时间，选择「加入图库并编码」。再通过「换图或拖入新图」加载另一张物品图，框选并点击「检索四点位」。图像、特征及历史记录保存在 runtime/，可在历史记录中管理。

## 数据与许可

公开版不附现场演示图片、图库、截图或个人操作记录。界面中的自测统计来自原版离线测试，仅适用于当时的样本与环境。不要上传本机的图片、特征、索引或复核结果。

本项目原创代码采用 [MIT 许可证](LICENSE)。第三方组件、模型和素材遵循各自许可。

## 本机数据库检查

启动后自动创建 `runtime/import-only.sqlite`。准备好上述运行环境后，在仓库根目录运行 `python check_database.py`，用临时库检查业务读写和 SQLite 完整性。测试不会写入正式数据目录。
