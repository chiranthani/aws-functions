const AWS = require('aws-sdk');
const s3 = new AWS.S3();
const fs = require('fs').promises;
const path = require('path');
const axios = require('axios');
const { exec } = require('child_process');
const util = require('util');

const execPromise = util.promisify(exec);

exports.handler = async (event) => {
  try {
    // 1. Get bucket and key from S3 event
    const bucket = event.Records[0].s3.bucket.name;
    const videoKey = decodeURIComponent(event.Records[0].s3.object.key.replace(/\+/g, ' '));

    // 2. Only process videos from explore/videos/
    if (!videoKey.startsWith('explore/videos/')) {
      console.log('Not a video upload, skipping.');
      return;
    }

    // 3. Download video to /tmp (Lambda temp storage)
    const videoFileName = path.basename(videoKey);
    const localVideoPath = `/tmp/${videoFileName}`;

    const videoFile = await s3.getObject({ Bucket: bucket, Key: videoKey }).promise();
    await fs.writeFile(localVideoPath, videoFile.Body);

    // 4. Generate thumbnail path
    const thumbnailFileName = videoFileName.replace(/\.\w+$/, '.jpg');
    const localThumbnailPath = `/tmp/${thumbnailFileName}`;

    // 5. Run ffmpeg (non-blocking)
    await execPromise(`/opt/bin/ffmpeg -i "${localVideoPath}" -ss 00:00:01.000 -vframes 1 "${localThumbnailPath}"`);

    // 6. Upload thumbnail to S3
    const thumbnailKey = videoKey.replace('explore/videos/', 'explore/thumbnails/').replace(/\.\w+$/, '.jpg');
    const thumbnailBody = await fs.readFile(localThumbnailPath);

    await s3.putObject({
      Bucket: bucket,
      Key: thumbnailKey,
      Body: thumbnailBody,
      ContentType: 'image/jpeg',
    }).promise();

    console.log('Thumbnail generated and uploaded:', thumbnailKey);

    // 7. Notify backend
    const stagingResponse = await axios.post(process.env.BACKEND_STAGING_API_URL, {
      video_key: videoKey,
      thumbnail_url: `${process.env.CLOUDFRONT_URL}/${thumbnailKey}`
    }, {
      headers: {
        'X-Lambda-Key': process.env.LAMBDA_API_KEY
      }
    });

    const liveResponse = await axios.post(process.env.BACKEND_LIVE_API_URL, {
      video_key: videoKey,
      thumbnail_url: `${process.env.CLOUDFRONT_URL}/${thumbnailKey}`
    }, {
      headers: {
        'X-Lambda-Key': process.env.LAMBDA_API_KEY
      }
    });


    // 8. Log memory usage for analysis
    const mem = process.memoryUsage();
    console.log('Memory usage (MB):', {
      rss: Math.round(mem.rss / 1024 / 1024),
      heapUsed: Math.round(mem.heapUsed / 1024 / 1024),
      external: Math.round(mem.external / 1024 / 1024),
    });

    console.log('Live API Response:', {
      status: liveResponse.status,
      data: liveResponse.data
    });

    return { statusCode: 200, body: 'Thumbnail created' };

  } catch (error) {
    console.error('Error generating thumbnail:', error);
    return { statusCode: 500, body: 'Error processing video' };
  }
};
