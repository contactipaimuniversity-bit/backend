"""Prépare le modèle d'embeddings de l'assistant (recherche par le sens, sans Groq).

Modèle d'origine : intfloat/multilingual-e5-small (licence MIT), version ONNX
quantifiée int8 de Xenova (onnx/model_quantized.onnx + tokenizer.json).

Allègement : on ne garde que les morceaux de mots écrits en alphabet latin
(91 457 sur 250 002). Le découpage d'un texte français est identique, mais le
modèle passe de 118 à 57 Mo et le vocabulaire de 17 Mo à 1,8 Mo.

Usage : pip install onnx numpy
        python preparer.py <dossier contenant tokenizer.json et onnx/model_quantized.onnx>
Produit modele.onnx.gz et vocab.txt (« score<TAB>morceau », une ligne par id).
"""
import gzip, json, re, shutil, sys

import onnx
from onnx import numpy_helper

source = sys.argv[1].rstrip('/\\') + '/'
tokenizer = json.load(open(source + 'tokenizer.json', encoding='utf-8'))
vocab = tokenizer['model']['vocab']
latin = re.compile("^[\u2581A-Za-z0-9àâäçéèêëîïôöùûüÿœæÀÂÄÇÉÈÊËÎÏÔÖÙÛÜŸŒÆ.,;:!?'\"«»“”‘’\\-–—…()%/&+*=#@_€$°×]+$")
speciaux = {0, 1, 2, 3, len(vocab) - 1}  # <s> <pad> </s> <unk> <mask>
garder = [i for i, (morceau, _) in enumerate(vocab) if i in speciaux or latin.match(morceau)]

modele = onnx.load(source + 'onnx/model_quantized.onnx')
for index, init in enumerate(modele.graph.initializer):
    if init.name == 'embeddings.word_embeddings.weight_quantized':
        poids = numpy_helper.to_array(init)
        modele.graph.initializer[index].CopyFrom(numpy_helper.from_array(poids[garder], init.name))
onnx.save(modele, 'modele.onnx')
with open('modele.onnx', 'rb') as entree, gzip.open('modele.onnx.gz', 'wb', 9) as sortie:
    shutil.copyfileobj(entree, sortie)

with open('vocab.txt', 'w', encoding='utf-8', newline='\n') as fichier:
    for i in garder:
        morceau, score = vocab[i]
        fichier.write(f'{score:.6f}\t{morceau}\n')
print(len(garder), 'morceaux gardés')
