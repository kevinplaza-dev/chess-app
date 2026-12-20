"""nginx keeps re-resolving API_UPSTREAM. Live check: scripts/nginx_redeploy_check.sh."""

import re
import unittest
from pathlib import Path

FRONTEND = Path(__file__).resolve().parents[1] / "frontend"


class NginxTemplateTests(unittest.TestCase):
    def test_api_is_reached_through_the_resolving_upstream(self) -> None:
        template = (FRONTEND / "nginx.conf.template").read_text(encoding="utf-8")
        self.assertIn("server ${API_UPSTREAM} resolve;", template)
        # The search-domain name is only a backup, so a bare name that works stays primary.
        self.assertIn("server ${API_UPSTREAM_FQDN} resolve backup;", template)
        self.assertIn("resolver ${NGINX_LOCAL_RESOLVERS}", template)
        # A fixed proxy_pass host is resolved once at start and goes stale after a redeploy.
        self.assertEqual(set(re.findall(r"proxy_pass (\S+);", template)), {"http://api"})

    def test_image_fills_and_substitutes_the_resolver(self) -> None:
        dockerfile = (FRONTEND / "Dockerfile").read_text(encoding="utf-8")
        self.assertIn("NGINX_ENTRYPOINT_LOCAL_RESOLVERS=1", dockerfile)
        names = re.search(r'NGINX_ENVSUBST_FILTER="\^\(([^)]*)\)\$"', dockerfile)
        assert names is not None
        self.assertEqual(
            set(names.group(1).split("|")),
            {"PORT", "API_UPSTREAM", "API_UPSTREAM_FQDN", "NGINX_LOCAL_RESOLVERS"},
        )

    def test_image_expands_a_bare_api_host_with_the_search_domain(self) -> None:
        # nginx's resolver ignores resolv.conf search domains (Render's bare hostport).
        # The entrypoint only sources executable *.envsh files, and must run it before
        # 20-envsubst-on-templates.sh fills in API_UPSTREAM_FQDN.
        script = "16-api-upstream-fqdn.envsh"
        self.assertTrue((FRONTEND / "docker-entrypoint.d" / script).is_file())
        dockerfile = (FRONTEND / "Dockerfile").read_text(encoding="utf-8")
        copy = f"COPY --chmod=755 docker-entrypoint.d/{script} /docker-entrypoint.d/"
        self.assertIn(copy, dockerfile)


if __name__ == "__main__":
    unittest.main()
