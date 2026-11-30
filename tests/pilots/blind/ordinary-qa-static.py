from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

class ExportHandler(SimpleHTTPRequestHandler):
    def do_GET(self):
        name, separator, query = self.path.partition("?")
        if name in ("/editor", "/widget", "/docs"):
            self.path = name + ".html" + separator + query
        super().do_GET()

ThreadingHTTPServer(("127.0.0.1", 4176), ExportHandler).serve_forever()
