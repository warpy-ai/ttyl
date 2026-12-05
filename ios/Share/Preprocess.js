// What Safari hands ttyl's share sheet for a page
// (NSExtensionJavaScriptPreprocessingFile in ios/project.yml): its link,
// title, the text you selected, and the page's text, sent as a file.
var Preprocess = function () {};

Preprocess.prototype = {
  run: function (args) {
    args.completionFunction({
      url: document.URL,
      title: document.title,
      selection: String(window.getSelection() || ""),
      text: (document.body ? document.body.innerText : "").slice(0, 200000),
    });
  },
  finalize: function () {},
};

var ExtensionPreprocessingJS = new Preprocess();
