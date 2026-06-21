mindmap
  root((K线操盘技术与形态理论))
    基础K线理论
      阳线
        大阳线：主力攻击
        小阳线：缓慢推升
        光头阳线：强势逼空
      阴线
        放量阴线：出货风险
        缩量阴线：洗盘
        光脚阴线：恐慌杀跌
      十字星
        高位十字星：变盘风险
        低位十字星：反转可能
      长上影线：上方抛压
      长下影线：主力承接
    经典K线组合
      阳包阴：多头反攻
      阴包阳：空头压制
      早晨之星：底部反转
      黄昏之星：顶部反转
      乌云盖顶：空头反击
    趋势K线理论
      多头排列
        MA5大于MA10大于MA20
        机构趋势行情
      空头排列：持续弱势
      趋势通道
        上升通道
        下降通道
      沿均线上涨：机构慢牛
    量价关系理论
      放量上涨：主力进场
      缩量上涨：虚涨风险
      放量滞涨：高位出货
      缩量回调：健康调整
      量价背离
        顶背离
        底背离
    主力操盘K线理论
      吸筹阶段
        横盘缩量
        缓慢抬高
      洗盘阶段
        假跌破
        长阴洗盘
        剧烈震荡
      拉升阶段
        放量突破
        连阳推进
        加速主升
      出货阶段
        放量长阴
        冲高回落
        高位震荡
      诱多行为
        假突破
        对倒放量
        拉高出货
    情绪周期理论
      龙头股
        首板
        二板
        高度板
        妖股
      情绪周期
        启动期
        发酵期
        高潮期
        分歧期
        退潮期
      地天板：情绪修复
      天地板：情绪崩塌
      反包板：情绪回暖
    国际主流理论
      Price Action裸K
      Wyckoff威科夫
        吸筹
        洗盘
        拉升
        派发
      Dow Theory道氏理论
        趋势
        波段
      SMC聪明钱理论
        流动性池
        BOS
        CHoCH
        Order Block
    A股特色理论
      涨停板战法
        打板
        接力
        卡位
        龙头
      宝塔线
        翻红
        翻黑
      筹码峰
        套牢区
        密集成交区
      DDE资金流
        主力净流入
        主力净流出
    盘口与资金行为
      分时结构
        强承接
        冲高回落
        均价线博弈
      Order Flow
        主动买
        主动卖
        Delta
      封单分析
        真封板
        假封板
      量化盘口
        高频震荡
        假突破
        程序对倒
    职业级核心思想
      K线本质：资金行为痕迹
      市场本质：多空筹码交换
      重点观察
        位置
        量能
        情绪
        主力行为
      核心目标：识别资金而非预测价格
## 2026-06-19 L2LLM system mindmap addendum

```mermaid
mindmap
  root((L2LLM))
    Live Market
      Realtime quote
      K-line and PixiJS rendering
      Level2 order book
      Ticks and tape
      Seconds MACD
      Local AI
      Third-party AI
        Chart analysis
        Microstructure analysis
    Research Lab
      Qlib Data Pipeline
        iFinD history
        Parquet and Arrow
        Research DuckDB
        Qlib Bin provider
      Factor Analysis
        Alpha158
        Alpha360
      Model Training
        LGBModel
        Recorder
        SignalRecord
      Backtest
        Prediction artifact workflow
        PortAnaRecord isolated only
      Prediction Score
        pred.pkl
      Portfolio Optimization
        Prediction score
        Volatility constraints
    Storage
      SQLite live hot path
      Redis cache
      DuckDB optional live analytics
      Research DuckDB separated
    Safety Defaults
      LIVE_DUCKDB_WRITES off
      RESEARCH_ALLOW_DUCKDB_FALLBACK off
      ENABLE_QLIB_PORTANA off
```
