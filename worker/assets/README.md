# DrawingML preset geometry

`presetShapeDefinitions.xml` is an unmodified copy from Apache POI:
https://github.com/apache/poi/blob/trunk/poi/src/main/resources/org/apache/poi/sl/draw/geom/presetShapeDefinitions.xml

Retrieved 2026-10-15. SHA-256:
`4a762444d8d85876881c02a5b1dedf6f73006fcd8acb7b4e393435615b37c780`

Apache License 2.0 and original NOTICE accompany this file. Only the shape
definitions are used; the Apache POI Java library is not bundled.

## Local embedding model

`models/bge-small-zh-v1.5/` is an optimized ONNX copy of BAAI's
`bge-small-zh-v1.5` Chinese embedding model:
https://huggingface.co/BAAI/bge-small-zh-v1.5

The upstream model is distributed under the MIT License (FlagEmbedding).
It is used locally for offline vector retrieval; no text is sent to a remote
embedding service.
