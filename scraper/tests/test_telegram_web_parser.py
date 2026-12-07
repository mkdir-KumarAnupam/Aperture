from app.clients.telegram import _TmeChannelParser


def test_tme_channel_parser_preserves_datetime_after_br_tags():
    html = """
    <div class="tgme_widget_message_wrap">
      <div class="tgme_widget_message" data-post="hindustantimes/41913">
        <div class="tgme_widget_message_bubble">
          <div class="tgme_widget_message_text">Line one.<br/><br/>Line two about India.<img src="x.jpg"/></div>
          <div class="tgme_widget_message_footer">
            <span class="tgme_widget_message_views">1.8K</span>
            <a class="tgme_widget_message_date"><time datetime="2026-12-06T17:32:01+00:00">17:32</time></a>
          </div>
        </div>
      </div>
    </div>
    """
    p = _TmeChannelParser()
    p.feed(html)
    p.close()
    assert len(p.messages) == 1
    msg = p.messages[0]
    assert msg["data_post"] == "hindustantimes/41913"
    assert msg["published_at"] == "2026-12-06T17:32:01+00:00"
    assert msg["views"] == 1800
    assert "Line two about India." in msg["text"]
