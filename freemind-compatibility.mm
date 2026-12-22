<map version="1.0.1">
  <node TEXT="学习笔记助手 · FreeMind 兼容性测试" ID="ID_COURSE_TEST">
    <font NAME="SansSerif" SIZE="16" BOLD="true"/>
    <richcontent TYPE="NOTE"><html><head></head><body>
      <p>这是一份格式测试文件，不是课程笔记，也不含需要学习的生物学结论。</p>
      <p>检查中文、章节层级、节点说明、出处、关联箭头和折叠状态在打开及另存后是否保留。</p>
    </body></html></richcontent>
    <node TEXT="动物生理学" ID="ID_PHYSIOLOGY" POSITION="right">
      <node TEXT="第一章 · 测试章节" ID="ID_CHAPTER">
        <node TEXT="知识点甲：概念与机制" ID="ID_CONCEPT_A" COLOR="#235B70">
          <richcontent TYPE="NOTE"><html><head></head><body>
            <p><b>详细说明：</b>这里存放概念解释、机制要点与条件。</p>
            <p><b>适用条件：</b>动物种类、阶段与实验条件应按已确认资料填写。</p>
            <p><b>出处：</b>第01课.m4a 00:12:34–00:13:10；课件第8页；课本识别文字第12页。</p>
            <p><b>关系：</b>知识点甲 → 知识点乙；类型：调节关系（仅为格式示例）。</p>
            <p><b>字符与公式显示测试：</b>甲 &amp; 乙；0 &lt; x &lt; 1；Ca<sup>2+</sup>；H<sub>2</sub>O；α、β、μ、↑、↓。</p>
          </body></html></richcontent>
          <arrowlink ID="Arrow_ID_A_TO_B" DESTINATION="ID_CONCEPT_B" COLOR="#235B70" STARTARROW="None" ENDARROW="Default"/>
        </node>
        <node TEXT="知识点乙：结构与功能" ID="ID_CONCEPT_B">
          <richcontent TYPE="NOTE"><html><head></head><body>
            <p><b>解释：</b>点击简短节点后，在说明区阅读完整内容。</p>
            <p><b>出处：</b>第01课转写校对结果，第3段。</p>
            <p><b>关联：</b>知识点甲 → 知识点乙；完整关系文字保留在节点说明中。</p>
          </body></html></richcontent>
        </node>
        <node TEXT="待确认：识别不清的内容" ID="ID_PENDING" FOLDED="true">
          <icon BUILTIN="help"/>
          <node TEXT="折叠内的子节点" ID="ID_FOLDED_CHILD"/>
        </node>
      </node>
    </node>
    <node TEXT="细胞生物学" ID="ID_CELL" POSITION="left">
      <node TEXT="短句节点与课程分支" ID="ID_CELL_CHILD"/>
    </node>
    <node TEXT="动物繁殖学" ID="ID_REPRODUCTION" POSITION="left">
      <node TEXT="项目主页（链接测试）" ID="ID_PROJECT_LINK" LINK="https://sourceforge.net/projects/freemind/"/>
    </node>
  </node>
</map>
