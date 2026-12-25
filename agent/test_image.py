from pathlib import Path
import re
import unittest

AGENT = Path(__file__).resolve().parent


class AgentImage(unittest.TestCase):
    def test_the_image_carries_every_module(self):
        dockerfile = (AGENT / "Dockerfile").read_text().replace("\\\n", " ")
        copies = re.findall(r"^COPY (.+) \./$", dockerfile, re.MULTILINE)
        self.assertEqual(len(copies), 1)
        modules = {
            path.name
            for path in AGENT.glob("*.py")
            if not path.name.startswith("test_")
        }
        self.assertIn("server.py", modules)
        self.assertEqual(set(copies[0].split()), modules)


if __name__ == "__main__":
    unittest.main()
