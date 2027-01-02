"""The blocks a custom page is built from, one module per type.

To add a type: write its module here (a config schema and a `BlockHandler`)
and list it in `registry.py`. The routes, ordering, permissions and deletion
are generic, and `page_blocks.type` is a plain string, so nothing else on
this side changes. Keep a schema able to read the configs already stored.
"""
