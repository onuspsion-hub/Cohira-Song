# Jupyter — Worked Examples

Concrete flows for the AI. All calls go through `jupyter.execute(action, params)`.

---

## 1. Orient yourself

```
jupyter.execute("get_version")
→ {"version": "2.14.0"}

jupyter.execute("list_kernelspecs")
→ {"default": "python3", "kernelspecs": {...}}
```

If `get_version` returns a connection error, tell the user to start Jupyter.

---

## 2. Run a quick calculation

```
jupyter.execute("start_kernel", {"name": "python3"})
→ {"id": "abc123", ...}

jupyter.execute("execute", {"code": "1 + 1"})
→ {"text": "", "result": {"text/plain": "2"}, "data": null, "error": null}
```

---

## 3. Data cleaning (stateful kernel)

```
jupyter.execute("execute", {"code": "import pandas as pd"})
jupyter.execute("execute", {"code": "df = pd.DataFrame({'a': [1,2,3], 'b': [4,5,6]})"})
jupyter.execute("execute", {"code": "df.describe()"})
→ {"result": {"text/plain": "...", "text/html": "<table>..."}}
```

Variables persist across calls in the same kernel.

---

## 4. Plot with Plotly

```
jupyter.execute("execute", {"code": "import plotly.express as px; fig = px.line(x=[1,2,3], y=[4,5,6]); fig.show()"})
→ {"data": {"application/vnd.plotly.v1+json": {...}}}
```

The figure arrives in `data` as JSON; the embedded JupyterLab UI renders it.

---

## 5. Create and save a notebook

```
jupyter.execute("create_notebook", {"path": "analysis.ipynb"})
jupyter.execute("save_notebook", {"path": "analysis.ipynb", "content": {...}})
jupyter.execute("read_notebook", {"path": "analysis.ipynb"})
```

---

## 6. Manage multiple kernels

```
jupyter.execute("start_kernel", {"name": "python3"})   # kernel A
jupyter.execute("start_kernel", {"name": "python3"})   # kernel B

jupyter.execute("execute", {"code": "x = 1", "kernel_id": "<A>"})
jupyter.execute("execute", {"code": "y = 2", "kernel_id": "<B>"})

jupyter.execute("list_kernels")
jupyter.execute("kill_kernel", {"kernel_id": "<B>"})
```

---

## 7. Common mistakes

| Mistake | Fix |
|---------|-----|
| Running code before starting a kernel | `start_kernel` first |
| Assuming a fresh namespace each call | Kernels are stateful — variables persist |
| Ignoring the `error` field | Check it after every `execute` |
| Forgetting to save | `save_notebook` after editing |
| Wrong token | Check `JUPYTER_TOKEN` |
