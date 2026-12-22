"""Compare a local ASR transcript with the cloud transcript for the same clip.

This is a disagreement check, not an accuracy benchmark: the cloud transcript
is not ground truth. Read the aligned differences to judge which is more
intelligible and which preserves technical terms.
"""
import re
import sys


def normalize(text):
    text = re.sub(r'[\s，。！？；：、,.!?;:"“”‘’()（）【】\[\]…—\-]', '', text or '')
    return text.lower()


def cer(reference, hypothesis):
    a, b = normalize(reference), normalize(hypothesis)
    previous = list(range(len(b) + 1))
    for i, left in enumerate(a, 1):
        current = [i]
        for j, right in enumerate(b, 1):
            current.append(min(current[-1] + 1, previous[j] + 1, previous[j - 1] + (left != right)))
        previous = current
    return previous[-1] / max(1, len(a)), previous[-1], len(a)


def read(path):
    raw = open(path, 'rb').read()
    for encoding in ('utf-8', 'gb18030', 'gbk'):
        try:
            return raw.decode(encoding)
        except UnicodeDecodeError:
            continue
    return raw.decode('utf-8', 'replace')


def main():
    cloud = read(sys.argv[1])
    local = read(sys.argv[2])
    rate, distance, size = cer(cloud, local)
    print('cloud chars', len(cloud), 'local chars', len(local))
    print('normalized reference', size, 'edit distance', distance, 'CER', round(rate, 4))
    print('cloud:', cloud[:400])
    print('local:', local[:400])


if __name__ == '__main__':
    main()
