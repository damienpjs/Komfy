"""transcribe.py ASR_DIR AUDIO: prints {"language", "text"} as its last line.

Run with the Python of the VoxCPM virtualenv, which holds faster-whisper and
its model for the voice workflows (cf. komfy-voxcpm). CPU only.
"""

import json
import sys

# Whisper invents words over music or silence: such segments are dropped.
NO_SPEECH = 0.6


def main(asr_dir, audio):
    from faster_whisper import WhisperModel

    model = WhisperModel(asr_dir, device="cpu", compute_type="int8")
    segments, info = model.transcribe(audio, beam_size=5)
    text = " ".join(s.text.strip() for s in segments if s.no_speech_prob < NO_SPEECH)
    print(json.dumps({"language": info.language, "text": text.strip()}))


if __name__ == "__main__":
    main(*sys.argv[1:])
